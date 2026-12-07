/**
 * Shared base classes for eISCP actions.
 *
 * These capture the lifecycle that every action repeats: subscribe to live
 * state, query the initial value, render, and tear the subscription down. Both
 * the generic configurable actions (eiscp-button/toggle/dial/dial-indicator)
 * and the pre-built dedicated actions (Power, Mute, Volume, ...) extend them.
 *
 * Each concrete action supplies its behavior through a `get*Config()` hook:
 * generic actions read it from the user's settings, dedicated actions return a
 * fixed literal and ignore settings.
 */

import {
	type DialAction,
	type DialDownEvent,
	type DialRotateEvent,
	type DidReceiveSettingsEvent,
	type KeyAction,
	type KeyDownEvent,
	type SendToPluginEvent,
	SingletonAction,
	type WillAppearEvent,
	type WillDisappearEvent,
	streamDeck,
} from "@elgato/streamdeck";
import type { FeedbackPayload } from "@elgato/streamdeck";
import type { JsonValue } from "@elgato/utils";
import { ConnectionManager } from "../adapter/eiscp/connection-manager.ts";
import { COMMAND_REGISTRY } from "../adapter/eiscp/command-registry.ts";
import { getDeviceStatusTracker, type DeviceStatus } from "../adapter/eiscp/device-status.ts";
import { getNowPlayingTracker } from "../adapter/eiscp/now-playing.ts";
import type { NowPlaying } from "../adapter/eiscp/now-playing.ts";
import { BindCoordinator, REBIND_DEBOUNCE_MS } from "./bind-coordinator.ts";
import { onNamesChanged } from "./dedicated/name-store.ts";
import { STRIP_HEIGHT, STRIP_SEGMENT_WIDTH } from "./cover-image.ts";
import { getStripRegistry } from "./strip-group.ts";
import { buildPanelFace, dedupeCover, PANEL_LAYOUT, PANEL_TITLE_KEY, panelItems, type PanelFace } from "./strip-panel.ts";
import {
	buildOverlayFace,
	overlayIsActive,
	trackOverlayEnabled,
	trackOverlaySeconds,
	type OverlayFace,
	type OverlayFaceOptions,
} from "./track-overlay.ts";
import { handleDeviceListMessage, rememberDevice } from "./pi-devices.ts";
import { handleNetworkBindingMessage, handleWakeSettingMessage } from "./pi-wake.ts";
import { encoderLayoutFor } from "./dedicated/catalog.ts";
import {
	actionIdFromManifestId,
	deviceIpToAdopt,
	dialIconFor,
	type EiscpActionSettings,
	explicitDeviceIp,
	feedbackStatusStyle,
	fireAndLog,
	forgetActionSettings,
	getCachedGlobalSettings,
	keyImageFor,
	nextToggleValue,
	pressIsSwallowed,
	wakeOnPressEnabled,
	readLastDevice,
	rememberActionSettings,
	resolveDeviceIp,
	formatCommandValue,
	generateColoredBg,
	getToggleColor,
	statusTitle,
	UNCONFIGURED_TITLE,
	waitForGlobalSettings,
} from "./eiscp-base.ts";

/**
 * How long to wait for the receiver's own `PWR01` after waking it. Measured at
 * ~1 s on a VSX-S520D; the unit also needs a moment before it accepts the next
 * command, which this wait doubles as.
 */
const WAKE_TIMEOUT_MS = 3000;

/** A track-change display that is currently up, and everything needed to redraw it. */
interface ActiveOverlay {
	/** The receiver's state at the moment of the change; deliberately frozen. */
	state: NowPlaying;
	until: number;
	/** How this action composes its picture (key 144x144, strip 200x100). */
	options: OverlayFaceOptions;
}

/** Behavior for a two-state on/off command (power, mute, ...). */
export interface ToggleConfig {
	command: string;
	onValue: string;
	offValue: string;
	/** If the command supports a hardware toggle (TG), prefer it over a soft flip. */
	toggleValue?: string;
}

/** Behavior for a one-shot key (transport key, prev/next cycler, up/down step). */
export interface KeyConfig {
	command: string;
	/** Optional so a generic button can show live state before a value is picked. */
	parameter?: string;
}

/** Behavior for an encoder (volume, input cycle, ...). */
export interface DialConfig {
	command: string;
	upParam: string;
	downParam: string;
	/** Optional secondary command sent on press, e.g. AMT to mute. */
	pressCommand?: string;
	pressParam?: string;
	/** Raw value of pressCommand that means "on" (defaults to its registry onValue, then "01"). */
	pressOnValue?: string;
	/**
	 * Set together with `pressOnValue` to make the press *flip* pressCommand rather
	 * than send `pressParam`. Reads the current value first, exactly like a toggle
	 * key does, so a press never assumes a state it has not seen.
	 */
	pressOffValue?: string;
	/** Title shown while the press command reads on (e.g. "MUTED"); falls back to "ON". */
	pressLabel?: string;
}

/** Common plumbing: scoped logger + per-action subscription bookkeeping. */
abstract class EiscpActionBase<TSettings extends EiscpActionSettings> extends SingletonAction<TSettings> {
	protected readonly logger: ReturnType<typeof streamDeck.logger.createScope>;
	private readonly subs = new Map<string, (() => void)[]>();
	/** Per-action bind generations + re-bind debounce (SDK-free, unit-tested). */
	private readonly binds = new BindCoordinator(REBIND_DEBOUNCE_MS);
	/** Receiver each action is currently bound to, so a render can ask for its status. */
	private readonly hosts = new Map<string, string>();
	/**
	 * Last image written per action and state, so an unchanged one is not re-sent.
	 *
	 * Renders run on every value update — turning a volume dial writes a title per
	 * tick — and the status image is the same for all of them. Skipping the repeats
	 * keeps a rotation from also sending a `setImage` frame per tick.
	 */
	private readonly paintedImages = new Map<string, string>();
	/**
	 * The short "what just started playing" display, per action, while it is up.
	 *
	 * Held as state rather than written directly, because the display must be a
	 * *function of the current state inside the normal render* rather than a second
	 * writer. Two stuck-title regressions in this repo (`3e0b685`) came from a
	 * separate write path that needed its own clearing path; here an expired overlay
	 * cannot leave anything behind, because the next render simply stops finding one.
	 *
	 * What is frozen is the **receiver's state**, not the finished picture. It is still
	 * a snapshot — the once-a-second `NTM` tick cannot get into it — but the face is
	 * built at render time, which is what lets a dial pick up a new role when a
	 * neighbour appears or disappears midway through (see `DialActionBase`).
	 */
	private readonly overlays = new Map<string, ActiveOverlay>();
	private readonly overlayTimers = new Map<string, ReturnType<typeof setTimeout>>();

	// Explicit scope string (class names are mangled by terser in release builds).
	constructor(scope: string) {
		super();
		this.logger = streamDeck.logger.createScope(scope);
	}

	protected trackSub(actionId: string, unsub: () => void): void {
		const arr = this.subs.get(actionId) ?? [];
		arr.push(unsub);
		this.subs.set(actionId, arr);
	}

	protected clearSubs(actionId: string): void {
		this.subs.get(actionId)?.forEach((u) => u());
		this.subs.delete(actionId);
	}

	/**
	 * Start a new bind generation for this action. A bind captures the
	 * returned token and checks isCurrentBind() after every await: a stale
	 * continuation (its query outlived a newer bind triggered by a settings
	 * change) must not touch the key any more, or it would clobber the fresh
	 * bind's title/state with results from the old configuration.
	 */
	protected nextBindGeneration(actionId: string): number {
		// Called exactly once at the start of every bind funnel, which makes it the
		// one place that knows a fresh paint is about to happen: forget what was
		// last drawn, so an appear after a profile switch (where Stream Deck resets
		// the key to its manifest image) always writes rather than being skipped as
		// unchanged.
		this.forgetPaintedImages(actionId);
		return this.binds.nextGeneration(actionId);
	}

	private forgetPaintedImages(actionId: string): void {
		for (const state of [0, 1]) this.paintedImages.delete(`${actionId}:${state}`);
	}

	protected isCurrentBind(actionId: string, generation: number): boolean {
		return this.binds.isCurrent(actionId, generation);
	}

	/**
	 * Debounced re-bind for settings changes: typing in the Custom IP field
	 * persists partial values, and re-binding each one would open TCP
	 * connections to unintended hosts. Only the last change within the
	 * debounce window binds.
	 */
	protected scheduleRebind(actionId: string, run: () => Promise<void>): void {
		this.binds.scheduleRebind(actionId, run, (err) => this.logger.error(`re-bind failed: ${err}`));
	}

	/**
	 * Keep the "last used receiver" memory and this action in step. Called first
	 * in every bind funnel, which is where both appear and settings changes land.
	 *
	 * A freshly dropped action adopts the remembered receiver into its *own*
	 * settings, so the key works right away and the PI's Device IP dropdown shows
	 * which device it talks to. Anything the user configured explicitly is left
	 * alone and instead becomes the new memory.
	 *
	 * @returns The settings to bind with — the adopted IP is returned directly
	 * rather than waited for via onDidReceiveSettings, so the key never flashes
	 * "No IP" first.
	 */
	protected async syncDeviceMemory(
		action: KeyAction<TSettings> | DialAction<TSettings>,
		settings: TSettings,
	): Promise<TSettings> {
		// Recorded before the first await: the PI can ask for the device list while
		// this bind is still waiting, and it pins the action's own selection from here.
		rememberActionSettings(action.id, settings);
		// Binds start before the initial settings load; without this wait a freshly
		// added action would decide "nothing remembered" on an empty cache and stay
		// on "No IP" until it was re-bound. Bounded, so a failed load cannot stall it.
		await waitForGlobalSettings();
		const last = readLastDevice(getCachedGlobalSettings());
		const adopt = deviceIpToAdopt(settings, last);
		if (adopt) {
			const next = { ...settings, deviceIp: adopt };
			rememberActionSettings(action.id, next);
			try {
				await action.setSettings(next);
			} catch (err) {
				// Binding with the adopted IP is still right; it just won't persist.
				this.logger.error(`could not persist the adopted device IP: ${err}`);
			}
			this.logger.debug(`adopted remembered device ${adopt}`);
			return next;
		}
		// Bootstrap only. Binds also run on every appear (profile load, deck
		// reconnect), so writing here unconditionally would leave the memory
		// pointing at whichever action happened to bind last rather than at the
		// device the user actually picked — noticeable with two receivers.
		if (!last) this.noteDevicePick(settings);
		return settings;
	}

	/**
	 * A settings change in the PI is a deliberate choice: make it the memory that
	 * freshly added actions adopt. No-op when the address is unchanged or absent.
	 */
	protected noteDevicePick(settings: TSettings): void {
		const own = explicitDeviceIp(settings);
		if (own) rememberDevice(own);
	}

	/**
	 * Follow the receiver's power/reachability state for as long as this action is
	 * bound to `host`, re-painting whenever it changes.
	 *
	 * `repaint` must render from what is already known (the ConnectionManager's
	 * cache) rather than query: a status change is not a value change, and a
	 * receiver that just went offline would only make the query time out.
	 */
	protected watchStatus(actionId: string, host: string, repaint: () => void): void {
		this.hosts.set(actionId, host);
		this.trackSub(
			actionId,
			getDeviceStatusTracker().onStatus(host, () => repaint()),
		);
	}

	/**
	 * Re-paint whenever an option name for `host` changes.
	 *
	 * A learned name already reaches the deck, but only by accident: it is learned
	 * from an `FLD` frame that the ConnectionManager broadcasts anyway, and the
	 * learned-name actions subscribe to that. A name typed in the Property Inspector
	 * produces no frame at all, so without this the key keeps the old title until
	 * something unrelated re-renders it.
	 *
	 * Like `watchStatus`, `repaint` must render from what is already known: a name
	 * change is not a value change, and querying would only bother the receiver.
	 */
	protected watchNames(actionId: string, host: string, repaint: () => void): void {
		this.trackSub(
			actionId,
			onNamesChanged((changed) => {
				if (changed === host) repaint();
			}),
		);
	}

	/** The receiver this action is bound to, if it has bound to one yet. */
	protected hostFor(actionId: string): string | undefined {
		return this.hosts.get(actionId);
	}

	/** Current status of the receiver this action is bound to. */
	protected statusFor(actionId: string): DeviceStatus {
		const host = this.hosts.get(actionId);
		return host ? getDeviceStatusTracker().getStatus(host) : "unknown";
	}

	/**
	 * Show the now-playing metadata briefly when the track changes, if this action
	 * is configured to.
	 *
	 * Called from the bind funnels next to `watchStatus`, and it subscribes **only**
	 * when enabled: the tracker treats a subscription as the declaration of interest,
	 * and during a cover transfer the receiver pushes ~1 800 frames per second. Off
	 * means genuinely free.
	 *
	 * `repaint` is the same closure `watchStatus` uses — it re-renders from the
	 * ConnectionManager's cache — so the fall-back at the end of the window goes
	 * through the ordinary path and cannot leave a stale face behind.
	 */
	protected watchTrackChanges(
		actionId: string,
		host: string,
		settings: TSettings,
		repaint: () => void,
		faceOptions: OverlayFaceOptions = {},
	): void {
		if (!trackOverlayEnabled(settings)) return;
		const tracker = getNowPlayingTracker();
		const seconds = trackOverlaySeconds(settings);

		this.trackSub(
			actionId,
			tracker.onTrackChange(host, (state) => {
				// Nothing worth showing: leave the element's own content alone rather
				// than hiding it behind an empty box.
				if (!buildOverlayFace(state, faceOptions)) return;
				const ms = this.overlayDurationMs(actionId) ?? seconds * 1000;
				this.overlays.set(actionId, { state, until: Date.now() + ms, options: faceOptions });
				this.armOverlayTimer(actionId, ms, repaint);
				repaint();
			}),
		);
		// A pre-fill so the very first change has a track title and a cover to show;
		// failures are ignored (see NowPlayingTracker.prime).
		void tracker.prime(host);
	}

	/**
	 * How long this action should hold the display, when something other than its own
	 * setting decides.
	 *
	 * Only dials override it: a row of cooperating panels that came up together and
	 * then fell apart one by one would read as a fault rather than as a setting.
	 */
	protected overlayDurationMs(_actionId: string): number | undefined {
		return undefined;
	}

	private armOverlayTimer(actionId: string, ms: number, repaint: () => void): void {
		clearTimeout(this.overlayTimers.get(actionId));
		const timer = setTimeout(() => {
			this.overlayTimers.delete(actionId);
			this.overlays.delete(actionId);
			repaint();
		}, ms);
		timer.unref?.();
		this.overlayTimers.set(actionId, timer);
	}

	/**
	 * The overlay face to draw instead of this action's own, or `undefined`.
	 *
	 * **Status beats metadata.** An unreachable receiver must still say `Offline`, and
	 * nothing is playing in standby, so the overlay only applies while the receiver is
	 * actually on. Checked here rather than at trigger time so a receiver that goes
	 * away mid-overlay stops showing it immediately.
	 */
	protected overlayState(actionId: string): ActiveOverlay | undefined {
		const active = this.overlays.get(actionId);
		if (!active) return undefined;
		const now = Date.now();
		// Expired: drop it so a later render need not re-check the clock.
		if (now >= active.until) {
			this.overlays.delete(actionId);
			return undefined;
		}
		return overlayIsActive(active.until, now, this.statusFor(actionId)) ? active : undefined;
	}

	protected overlayFace(actionId: string): OverlayFace | undefined {
		const active = this.overlayState(actionId);
		return active ? buildOverlayFace(active.state, active.options) : undefined;
	}

	private clearOverlay(actionId: string): void {
		clearTimeout(this.overlayTimers.get(actionId));
		this.overlayTimers.delete(actionId);
		this.overlays.delete(actionId);
	}

	/**
	 * Power the receiver on if this command would otherwise be slept through.
	 *
	 * A receiver in standby drops most sets without a word (measured; see
	 * `STANDBY_HONOURED_COMMANDS`), so the press would look successful and do
	 * nothing. Waking first is what the user asked the key to do — switchable off
	 * in the Property Inspector for anyone who does not want a key press to power
	 * up their amplifier.
	 *
	 * Deliberately best-effort: a failed or slow wake still lets the command
	 * through, so this never becomes a new way for a press to be swallowed.
	 */
	protected async wakeIfNeeded(host: string, command: string): Promise<void> {
		const tracker = getDeviceStatusTracker();
		if (!pressIsSwallowed(tracker.getStatus(host), command)) return;
		if (!wakeOnPressEnabled()) return;
		this.logger.debug(`waking ${host} before ${command}`);
		try {
			await ConnectionManager.getInstance().sendCommand(host, "PWR", "01");
		} catch (err) {
			this.logger.warn(`wake before ${command} failed: ${err}`);
			return;
		}
		// The receiver announces the change itself; the tracker turns that frame into
		// a status, so this waits for the device rather than for a fixed delay.
		if (!(await tracker.waitForStatus(host, "on", WAKE_TIMEOUT_MS))) {
			this.logger.warn(`${host} did not confirm power-on within ${WAKE_TIMEOUT_MS} ms; sending anyway`);
		}
	}

	/**
	 * Press feedback that does not lie: the checkmark means "the receiver acted on
	 * it", not "the write succeeded". With waking switched off, a set sent into
	 * standby is dropped silently, and `showOk` used to claim otherwise.
	 */
	protected reportPress(action: KeyAction<TSettings> | DialAction<TSettings>, command: string): void {
		const swallowed = pressIsSwallowed(this.statusFor(action.id), command);
		if (swallowed) {
			this.logger.info(`${command} was sent while the receiver is in standby; it will be ignored`);
			fireAndLog(action.showAlert(), this.logger, "showAlert");
			return;
		}
		// showOk is keypad-only.
		if (action.isKey()) fireAndLog(action.showOk(), this.logger, "showOk");
	}

	/**
	 * Paint a key's status image. `state` matters for two-state actions: the state
	 * that is not currently shown can become visible without another render, so
	 * both have to be written.
	 */
	protected paintKeyImage(action: KeyAction<TSettings>, command: string | undefined, states: readonly (0 | 1)[]): void {
		const status = this.statusFor(action.id);
		const overlay = this.overlayFace(action.id);
		for (const state of states) {
			// While the short track-change display is up it replaces the picture for
			// every state, so switching state underneath it cannot reveal the normal one.
			const image = overlay ? overlay.image : keyImageFor(this.manifestId, status, command, state);
			this.writeKeyImage(action, image, state);
		}
	}

	/**
	 * Write one key image, skipping an unchanged one.
	 *
	 * Separate from `paintKeyImage` so subclasses that compute their own picture (the
	 * now-playing key composes a cover) get the same de-duplication. Renders run on
	 * every value update, and a ~173 KB composed cover re-sent per update would be
	 * expensive for nothing.
	 */
	protected writeKeyImage(action: KeyAction<TSettings>, image: string | undefined, state: 0 | 1): void {
		const key = `${action.id}:${state}`;
		// "" stands for the manifest image, so "no image yet" and "back to the
		// manifest image" are distinguishable.
		if (this.paintedImages.get(key) === (image ?? "")) return;
		this.paintedImages.set(key, image ?? "");
		// undefined restores the manifest image, i.e. the normal, lit look.
		fireAndLog(action.setImage(image, { state }), this.logger, "setImage");
	}

	/** A key's title, with the "Offline" decoration applied. */
	protected paintKeyTitle(action: KeyAction<TSettings>, base: string | undefined): void {
		const overlay = this.overlayFace(action.id);
		const text = overlay ? overlay.keyTitle : statusTitle(base, this.statusFor(action.id));
		fireAndLog(action.setTitle(text), this.logger, "setTitle");
	}

	override async onWillDisappear(ev: WillDisappearEvent<TSettings>): Promise<void> {
		this.clearSubs(ev.action.id);
		// Invalidate pending binds and cancel a queued re-bind.
		this.binds.invalidate(ev.action.id);
		forgetActionSettings(ev.action.id);
		this.hosts.delete(ev.action.id);
		this.forgetPaintedImages(ev.action.id);
		this.clearOverlay(ev.action.id);
	}

	/**
	 * Answer the PI's Device IP data-source request. Every action's PI shows the
	 * device dropdown, so it lives on the shared base; subclasses that override
	 * onSendToPlugin (e.g. the learned-name cyclers) must call super.
	 */
	override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, TSettings>): Promise<void> {
		if (await handleWakeSettingMessage(ev)) return;
		if (await handleNetworkBindingMessage(ev)) return;
		await handleDeviceListMessage(ev);
	}
}

// ---------------------------------------------------------------------------

export abstract class ToggleActionBase<TSettings extends EiscpActionSettings> extends EiscpActionBase<TSettings> {
	/** Set false on dedicated toggles that ship distinct on/off State images. */
	protected coloredBackground = true;
	/** Whether to overlay the current value as the key title. */
	protected showTitle = true;

	protected abstract getToggleConfig(settings: TSettings): ToggleConfig | undefined;

	protected render(action: KeyAction<TSettings>, cfg: ToggleConfig, rawValue: string): void {
		const isOn = rawValue === cfg.onValue;
		this.logger.debug(`render ${cfg.command}: ${rawValue} -> isOn=${isOn}`);
		fireAndLog(action.setState(isOn ? 1 : 0), this.logger, "setState");
		this.paintToggleImage(action, cfg, isOn);
		// A title-less toggle (Power/Mute) passes undefined, which restores the
		// user's own title — and clears a degraded one. statusTitle still gets to
		// overrule it with "Offline".
		this.paintKeyTitle(action, this.showTitle ? formatCommandValue(cfg.command, rawValue) : undefined);
	}

	/**
	 * The key's picture, in whichever of the two styles this toggle uses: a flat
	 * colour generated here, or the two State images from the manifest.
	 */
	private paintToggleImage(action: KeyAction<TSettings>, cfg: ToggleConfig, isOn: boolean): void {
		const status = this.statusFor(action.id);
		// The coloured-background branch writes setImage itself, so it has to ask about
		// the overlay too; paintKeyImage already does.
		if (this.overlayFace(action.id)) {
			this.paintKeyImage(action, cfg.command, [0, 1]);
			return;
		}
		if (this.coloredBackground) {
			const color = getToggleColor(cfg.command, isOn);
			fireAndLog(action.setImage(generateColoredBg(color, status, cfg.command)), this.logger, "setImage");
			return;
		}
		// Both states: Stream Deck keeps a per-state image, and the state we are not
		// showing right now becomes visible on the next value change without a
		// render of its own.
		this.paintKeyImage(action, cfg.command, [0, 1]);
	}

	override async onWillAppear(ev: WillAppearEvent<TSettings>): Promise<void> {
		if (!ev.action.isKey()) return;
		await this.bindKey(ev.action, ev.payload.settings);
	}

	/**
	 * Settings changes (e.g. the device IP picked in the PI after the key
	 * showed "No IP") must re-run the appear wiring — the SDK does not
	 * re-fire onWillAppear, so a degraded title would otherwise stick.
	 */
	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<TSettings>): Promise<void> {
		if (!ev.action.isKey()) return;
		const action = ev.action;
		const settings = ev.payload.settings;
		rememberActionSettings(action.id, settings);
		this.scheduleRebind(action.id, async () => {
			this.noteDevicePick(settings);
			await this.bindKey(action, settings);
		});
	}

	private async bindKey(action: KeyAction<TSettings>, rawSettings: TSettings): Promise<void> {
		// Taken before the first await: syncDeviceMemory waits for the settings
		// load, and onWillDisappear (page/profile switch) invalidates pending binds
		// during that window. A generation taken afterwards would survive that
		// invalidation and subscribe on behalf of a key that is already gone.
		const generation = this.nextBindGeneration(action.id);
		const fresh = () => this.isCurrentBind(action.id, generation);
		const settings = await this.syncDeviceMemory(action, rawSettings);
		if (!fresh()) return;
		const cfg = this.getToggleConfig(settings);
		if (!cfg) {
			this.logger.warn("bindKey: no command configured, skipping");
			return;
		}
		// Stream Deck may re-fire onWillAppear without an intervening
		// onWillDisappear (profile switch, reconnect); drop stale subs first.
		this.clearSubs(action.id);
		const host = resolveDeviceIp(settings);
		if (!host) {
			this.logger.warn("bindKey: no device IP configured");
			// Unconditional: title-less toggles (Power/Mute) would otherwise
			// look fully functional with no IP configured at all.
			fireAndLog(action.setTitle(UNCONFIGURED_TITLE), this.logger, "setTitle");
			return;
		}
		const mgr = ConnectionManager.getInstance();

		this.trackSub(
			action.id,
			mgr.onCommandUpdate(host, cfg.command, (raw) => this.render(action, cfg, raw)),
		);
		// Re-paint on a power/reachability change, from the cached value: the status
		// changed, the value did not, and querying an offline receiver only stalls.
		const repaint = (): void => {
			const cached = mgr.getCachedValue(host, cfg.command);
			if (cached !== undefined) this.render(action, cfg, cached);
			else this.renderWithoutValue(action, cfg);
		};
		this.watchStatus(action.id, host, repaint);
		// Same closure for the short track-change display, so its fall-back goes
		// through the ordinary render rather than a second writer.
		this.watchTrackChanges(action.id, host, settings, repaint);

		try {
			const value = await mgr.queryCommand(host, cfg.command);
			if (!fresh()) return; // a newer bind owns the key now
			this.render(action, cfg, value);
		} catch (err) {
			this.logger.error(`bindKey: query ${cfg.command} on ${host} failed: ${err}`);
			if (!fresh()) return;
			// Degrade visibly instead of showing a stale/empty key; render()
			// restores the configured title on the next successful update.
			this.renderWithoutValue(action, cfg);
		}
	}

	/**
	 * The key when its value is unknown — the initial query failed, or a status
	 * change arrived before any value did. Shows the state decoration and a "?"
	 * where a value would be, so the key never looks like a working one.
	 */
	private renderWithoutValue(action: KeyAction<TSettings>, cfg: ToggleConfig): void {
		if (!this.coloredBackground) this.paintKeyImage(action, cfg.command, [0, 1]);
		this.paintKeyTitle(action, "?");
	}

	override async onKeyDown(ev: KeyDownEvent<TSettings>): Promise<void> {
		const cfg = this.getToggleConfig(ev.payload.settings);
		if (!cfg) {
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
			return;
		}
		const host = resolveDeviceIp(ev.payload.settings);
		if (!host) {
			this.logger.warn("onKeyDown: no device IP configured");
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
			return;
		}
		const mgr = ConnectionManager.getInstance();
		try {
			await this.wakeIfNeeded(host, cfg.command);
			if (cfg.toggleValue) {
				await mgr.sendCommand(host, cfg.command, cfg.toggleValue);
			} else {
				// Soft flip needs the real current state. With a cold cache,
				// blindly assuming "off" would send onValue and report success
				// for a command that may not even be deliverable — query first.
				let current = mgr.getCachedValue(host, cfg.command);
				if (current === undefined) {
					current = await mgr.queryCommand(host, cfg.command);
				}
				await mgr.sendCommand(host, cfg.command, nextToggleValue(current, cfg));
			}
			this.reportPress(ev.action, cfg.command);
		} catch (err) {
			this.logger.error(`onKeyDown: toggle ${cfg.command} on ${host} failed: ${err}`);
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
		}
	}
}

// ---------------------------------------------------------------------------

export abstract class KeyActionBase<TSettings extends EiscpActionSettings> extends EiscpActionBase<TSettings> {
	/**
	 * Whether the key reflects live state as its title. Cyclers (Next Input)
	 * benefit from it; fire-and-forget keys (transport) have no queryable state.
	 */
	protected showsState = true;

	protected abstract getKeyConfig(settings: TSettings): KeyConfig | undefined;

	/**
	 * Title for a key that shows no live state. `undefined` means "the user's own
	 * title"; the transport key overrides this with its function's label.
	 */
	protected statelessTitle(_settings: TSettings): string | undefined {
		return undefined;
	}

	protected render(action: KeyAction<TSettings>, cfg: KeyConfig, rawValue: string): void {
		this.paintKeyImage(action, cfg.command, [0]);
		if (this.showsState) this.paintKeyTitle(action, formatCommandValue(cfg.command, rawValue));
	}

	override async onWillAppear(ev: WillAppearEvent<TSettings>): Promise<void> {
		if (!ev.action.isKey()) return;
		await this.bindKey(ev.action, ev.payload.settings);
	}

	/** See ToggleActionBase.onDidReceiveSettings: clears stuck degraded titles. */
	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<TSettings>): Promise<void> {
		if (!ev.action.isKey()) return;
		const action = ev.action;
		const settings = ev.payload.settings;
		rememberActionSettings(action.id, settings);
		this.scheduleRebind(action.id, async () => {
			this.noteDevicePick(settings);
			await this.bindKey(action, settings);
		});
	}

	/**
	 * @returns The settings the key was bound with — the same object overrides
	 * must reason about, since syncDeviceMemory may have adopted an IP that the
	 * raw settings do not carry yet.
	 */
	protected async bindKey(action: KeyAction<TSettings>, rawSettings: TSettings): Promise<TSettings> {
		// See ToggleActionBase.bindKey: the generation must predate the first await.
		const generation = this.nextBindGeneration(action.id);
		const fresh = () => this.isCurrentBind(action.id, generation);
		const settings = await this.syncDeviceMemory(action, rawSettings);
		if (!fresh()) return settings;
		const cfg = this.getKeyConfig(settings);
		if (!cfg) {
			this.logger.warn("bindKey: no command configured");
			fireAndLog(action.setTitle("?"), this.logger, "setTitle");
			return settings;
		}
		this.clearSubs(action.id); // drop stale subs on a repeated bind
		const host = resolveDeviceIp(settings);
		if (!host) {
			// Even state-less keys (transport, tone steppers) must reveal a
			// missing IP; they would otherwise look functional until pressed.
			this.logger.warn("bindKey: no device IP configured");
			fireAndLog(action.setTitle(UNCONFIGURED_TITLE), this.logger, "setTitle");
			return settings;
		}
		if (!this.showsState) {
			// No value to show, but the receiver's state still applies: a transport
			// key or a tone stepper is just as useless in standby as any other.
			// Painting through the same helper also clears a lingering "No IP".
			const paint = (): void => {
				this.paintKeyImage(action, cfg.command, [0]);
				this.paintKeyTitle(action, this.statelessTitle(settings));
			};
			this.watchStatus(action.id, host, paint);
			this.watchTrackChanges(action.id, host, settings, paint);
			paint();
			return settings;
		}
		const mgr = ConnectionManager.getInstance();

		this.trackSub(
			action.id,
			mgr.onCommandUpdate(host, cfg.command, (raw) => this.render(action, cfg, raw)),
		);
		// See ToggleActionBase.bindKey: re-paint from the cache, never re-query.
		const repaint = (): void => {
			const cached = mgr.getCachedValue(host, cfg.command);
			if (cached !== undefined) this.render(action, cfg, cached);
			else this.renderWithoutValue(action, cfg);
		};
		this.watchStatus(action.id, host, repaint);
		this.watchTrackChanges(action.id, host, settings, repaint);
		try {
			const value = await mgr.queryCommand(host, cfg.command);
			if (!fresh()) return settings; // a newer bind owns the key now
			this.render(action, cfg, value);
		} catch (err) {
			this.logger.error(`bindKey: query ${cfg.command} failed: ${err}`);
			if (!fresh()) return settings;
			this.renderWithoutValue(action, cfg);
		}
		return settings;
	}

	/** The key with its value unknown; the command name is the honest placeholder. */
	private renderWithoutValue(action: KeyAction<TSettings>, cfg: KeyConfig): void {
		this.paintKeyImage(action, cfg.command, [0]);
		this.paintKeyTitle(action, cfg.command);
	}

	override async onKeyDown(ev: KeyDownEvent<TSettings>): Promise<void> {
		const cfg = this.getKeyConfig(ev.payload.settings);
		if (!cfg || !cfg.parameter) {
			this.logger.warn("onKeyDown: missing command/parameter");
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
			return;
		}
		const host = resolveDeviceIp(ev.payload.settings);
		if (!host) {
			this.logger.warn("onKeyDown: no device IP configured");
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
			return;
		}
		const mgr = ConnectionManager.getInstance();
		try {
			await this.wakeIfNeeded(host, cfg.command);
			await mgr.sendCommand(host, cfg.command, cfg.parameter);
			this.reportPress(ev.action, cfg.command);
		} catch (err) {
			this.logger.error(`onKeyDown: ${cfg.command} ${cfg.parameter} failed: ${err}`);
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
		}
	}
}

// ---------------------------------------------------------------------------

export abstract class DialActionBase<TSettings extends EiscpActionSettings> extends EiscpActionBase<TSettings> {
	private readonly pressState = new Map<string, string>();
	/** Which deck each dial sits on, so a removal can find its group again. */
	private readonly deviceIds = new Map<string, string>();
	/** The layout each dial is currently on, so an unchanged one is not re-sent. */
	private readonly layouts = new Map<string, string>();
	/**
	 * The cover each dial was last sent, so an unchanged one is not sent again.
	 *
	 * A track-change display repaints once per track and never noticed the cost. A
	 * permanent one repaints once per second — `NTM` ticks — and a composed cover is
	 * ~173 KB, so re-sending it would put ten megabytes a minute through the socket for
	 * a picture that did not move. The keys have had this since the beginning
	 * (`writeKeyImage`); the dial path never needed it until something painted at 1 Hz.
	 */
	private readonly lastCover = new Map<string, string>();

	protected abstract getDialConfig(settings: TSettings): DialConfig | undefined;

	/**
	 * The layout this dial's manifest entry declares.
	 *
	 * Needed because switching the cooperating panels on replaces it, and switching
	 * them off has to put it back — there is no "revert to the manifest" call. Read
	 * from the catalog the manifest itself is generated from rather than repeated per
	 * class, so a dial cannot be restored to a layout it never had. `$A1` is the
	 * fallback for the same reason it is the majority: it is the one with no bar.
	 */
	protected manifestLayout(): string {
		return encoderLayoutFor(actionIdFromManifestId(this.manifestId)) ?? "$A1";
	}

	/**
	 * Build the touch-strip feedback. Implemented per layout ($A1 text vs $B1 bar).
	 *
	 * Returns the payload instead of sending it, so the single sender below can
	 * apply the receiver's state to every dial without five call sites having to
	 * remember to.
	 */
	protected abstract buildFeedback(
		cfg: DialConfig,
		rawValue: string,
		settings: TSettings,
		pressOn: boolean,
	): FeedbackPayload;

	/**
	 * A face this dial wears all the time, ahead of any track-change display.
	 *
	 * Untouched by every dial but the Now Playing one, which is the point: the short
	 * display is an interruption of the dial's own face, and a permanent one is the
	 * reverse. Expressing it as the same `PanelFace` means both go through the one
	 * sender below rather than growing a second writer to the same layout.
	 */
	protected standingFace(_action: DialAction<TSettings>): PanelFace | undefined {
		return undefined;
	}

	/**
	 * Whether this dial belongs on the panel layout at all.
	 *
	 * Defaults to the cooperating display's own opt-in. A dial that is *always* on it
	 * says so here instead, and then does not have to pretend to want a track-change
	 * display it would never fall back from.
	 */
	protected wantsPanelLayout(settings: TSettings): boolean {
		return trackOverlayEnabled(settings);
	}

	/**
	 * Anything else this dial needs subscribed, once the bind has succeeded.
	 *
	 * `bind` is private and its `repaint` closure is local, so a subclass that has to
	 * redraw on something other than its own command — a Now Playing dial redraws on the
	 * receiver's once-a-second time tick — has no way to reach either. Handing the
	 * closure over keeps the render funnel single: everything still repaints the same way.
	 */
	protected bindExtras(
		_action: DialAction<TSettings>,
		_cfg: DialConfig,
		_settings: TSettings,
		_host: string,
		_repaint: () => void,
	): void {}

	/**
	 * This dial's share of the group display, or `undefined` for its own face.
	 *
	 * The role is looked up **at render time** rather than remembered at trigger time,
	 * which is what lets a dial become the cover when its left-hand neighbour is pulled
	 * out mid-display. The plan is made against the strings that are actually playing,
	 * so a long title takes a second panel instead of shrinking (see `planPanels`).
	 */
	private panelFor(action: DialAction<TSettings>): PanelFace | undefined {
		const active = this.overlayState(action.id);
		if (!active) return undefined;
		const deviceId = this.deviceIds.get(action.id);
		const { state } = active;
		// Not registered (no host yet, or panels switched off): a lone dial shows the
		// whole thing itself, which is the one-segment case of the same layout.
		const assignment = deviceId
			? getStripRegistry()
					.assignments(deviceId, { texts: { track: state.track, artist: state.artist, album: state.album } })
					.get(action.id)
			: undefined;
		const face = buildPanelFace(state, assignment ?? { role: "all", position: 0, groupSize: 1 });
		return face.passive ? undefined : face;
	}

	/**
	 * Send a dial's feedback with the receiver's state applied.
	 *
	 * Every item gets an explicit opacity, including the normal one: the layout
	 * keeps what it was last given, so returning to normal has to be said out loud
	 * or a dimmed strip stays dimmed forever. The same rule is why the panel items are
	 * written on every send while this dial is on the panel layout — leaving one out is
	 * not "no change", it is "keep showing the old thing".
	 */
	protected sendFeedback(action: DialAction<TSettings>, cfg: DialConfig, payload: FeedbackPayload): void {
		const { opacity, title } = feedbackStatusStyle(this.statusFor(action.id), cfg.command);
		// The panel display only exists on the layout that has the items for it. If the
		// layout switch failed (it is logged), the dial keeps its own face for the few
		// seconds instead of writing into keys that are not there and going blank.
		const onPanelLayout = this.layouts.get(action.id) === PANEL_LAYOUT;
		// A standing face comes first: it is what this dial *is*, and a track-change
		// display would be interrupting itself.
		const panel = onPanelLayout ? (this.standingFace(action) ?? this.panelFor(action)) : undefined;
		const items: FeedbackPayload = {};
		if (onPanelLayout) {
			for (const [key, { kind: _kind, ...item }] of Object.entries(panelItems(panel ?? { lines: [], passive: true }))) {
				// A hidden item gets `opacity: 0` as well as `enabled: false`. Belt and
				// braces on purpose: one of the two mechanisms already turned out not to
				// apply to every item type, and a stale line drawn over the panel text is
				// exactly the failure this is meant to prevent.
				items[key] = { ...item, opacity: item.enabled ? opacity : 0 };
			}
			const remembered = dedupeCover(items as Record<string, unknown>, this.lastCover.get(action.id));
			if (remembered !== undefined) this.lastCover.set(action.id, remembered);
		}
		if (panel && !panel.withOwnFace) {
			// The panel display owns the whole segment; the dial's own face is switched
			// off by `panelItems`, so nothing from `payload` applies. `withOwnFace` is the
			// one face that shares: it keeps the cover and lets the loop below draw over it.
			fireAndLog(action.setFeedback(items), this.logger, "setFeedback");
			return;
		}

		// The icon slot needs a value in BOTH directions, and getting that wrong is how
		// a cover stuck to the touch strip for good: a layout item keeps whatever it was
		// last given, so there is no way to *unset* the picture — writing only
		// `{ opacity }` left the previous image in place forever. The way back is to
		// write the action's own icon again.
		//
		// A *fallback*, though, not an override: `buildFeedback` returns a whole payload,
		// and an implementation that draws its own icon — to show a press state, say —
		// must not have it silently dropped here.
		const ownIcon = dialIconFor(this.manifestId, this.statusFor(action.id), cfg.command);
		const decorated: FeedbackPayload = { ...items, ...payload };
		for (const key of ["icon", "title", "value"] as const) {
			const item = payload[key];
			// The implementations all pass plain strings; wrap them so the opacity can
			// ride along, and let "Offline" take over the title. An item that is already
			// an object keeps its other properties.
			const base: Record<string, unknown> =
				typeof item === "object" && item !== null ? { ...item } : typeof item === "string" ? { value: item } : {};
			// When neither the payload nor the catalog offers an icon we leave the slot
			// alone rather than blanking it: `""` would clear it with no way back.
			if (key === "icon" && base["value"] === undefined && ownIcon) base["value"] = ownIcon;
			const override = key === "title" && title !== undefined ? { value: title } : {};
			// The panel layout calls the label something else on purpose — a text item
			// keyed `title` belongs to Stream Deck, which keeps it on screen whatever the
			// payload says. `title` is still written for the built-in layouts.
			const target = key === "title" && onPanelLayout ? PANEL_TITLE_KEY : key;
			if (target !== key) delete decorated[key];
			decorated[target] = { ...base, ...override, opacity, enabled: true };
		}
		const indicator = payload["indicator"];
		// On the panel layout the bar exists for every dial, including the `$A1` ones
		// that never fill it — so "this dial has no bar" has to be said, or they would
		// grow an empty one. An implementation that disabled it itself keeps its answer.
		decorated["indicator"] =
			indicator !== undefined && typeof indicator === "object"
				? { enabled: true, ...indicator, opacity }
				: { enabled: false };
		fireAndLog(action.setFeedback(decorated), this.logger, "setFeedback");
	}

	/**
	 * Put this dial on (or off) the cooperating-panel layout.
	 *
	 * Once per bind, never per track change: the panel and the dial's own face live in
	 * the *same* layout and are switched with `enabled`, so nothing here runs while
	 * music is playing. Seeded from `manifestLayout()` so a dial that never uses panels
	 * sends no layout message at all and looks exactly as it did before.
	 */
	private async applyLayout(action: DialAction<TSettings>, panels: boolean): Promise<void> {
		const wanted = panels ? PANEL_LAYOUT : this.manifestLayout();
		const current = this.layouts.get(action.id) ?? this.manifestLayout();
		if (current === wanted) {
			this.layouts.set(action.id, wanted);
			return;
		}
		this.layouts.set(action.id, wanted);
		// A new layout starts with empty items, so the cover this dial "already has" is
		// gone with the old one — forgetting it is what stops the deduplication from
		// suppressing the first picture on the new layout.
		this.lastCover.delete(action.id);
		try {
			await action.setFeedbackLayout(wanted);
			// Worth an INFO line although it is the happy path: it happens once per bind,
			// and "the touch strip looks wrong" is otherwise indistinguishable from "the
			// layout never changed".
			this.logger.info(`touch strip on ${wanted} (was ${current})`);
		} catch (err) {
			// Leave the map on the old value so the next bind tries again rather than
			// believing a layout that was never applied.
			this.layouts.set(action.id, current);
			this.logger.error(`could not switch the touch strip to ${wanted}: ${err}`);
		}
	}

	/**
	 * Announce (or withdraw) this dial's place in its deck's panel group.
	 *
	 * Membership *is* the opt-in: only dials with the track-change display switched on
	 * take part, so a neighbour that does not want it also breaks the run rather than
	 * silently leaving a hole in the middle of the picture.
	 */
	private joinStrip(action: DialAction<TSettings>, settings: TSettings, host: string | undefined): void {
		const deviceId = action.device.id;
		this.deviceIds.set(action.id, deviceId);
		const registry = getStripRegistry();
		if (!trackOverlayEnabled(settings) || !host) {
			registry.remove(deviceId, action.id);
			return;
		}
		registry.add(deviceId, action.id, action.coordinates?.column ?? 0, {
			host,
			seconds: trackOverlaySeconds(settings),
		});
	}

	protected override overlayDurationMs(actionId: string): number | undefined {
		const deviceId = this.deviceIds.get(actionId);
		return deviceId ? getStripRegistry().groupDurationMs(deviceId, actionId) : undefined;
	}

	protected isPressOn(actionId: string, cfg: DialConfig): boolean {
		const pressCmd = cfg.pressCommand;
		if (!pressCmd || pressCmd === cfg.command) return false;
		const raw = this.pressState.get(actionId);
		if (!raw) return false;
		const def = COMMAND_REGISTRY[pressCmd];
		const registryOn = def?.actionType === "toggle" ? def.onValue : undefined;
		return raw === (cfg.pressOnValue ?? registryOn ?? "01");
	}

	/**
	 * Extra commands that should ALSO trigger a re-render of the touch strip,
	 * re-using the cached value of `cfg.command`. Used by learned-name dials that
	 * must redraw when an "FLD" name-learning event arrives even though the
	 * SLI/LMD value itself did not change. Defaults to none.
	 */
	protected extraRerenderCommands(_cfg: DialConfig): string[] {
		return [];
	}

	/**
	 * Whether this dial's strip shows an option *name*, and so has to redraw when one
	 * changes without the receiver saying anything (a name typed in the PI).
	 * Command-keyed re-renders cannot express that; see `watchNames`.
	 */
	protected rerendersOnNameChange(): boolean {
		return false;
	}

	override async onWillAppear(ev: WillAppearEvent<TSettings>): Promise<void> {
		if (ev.action.isDial()) await this.bind(ev.action, ev.payload.settings);
	}

	/**
	 * Re-bind when settings change in the PI (e.g. the press action was switched):
	 * the SDK does not re-fire onWillAppear, so re-subscribe to the (possibly new)
	 * press command and re-render. onDialDown already reads fresh settings.
	 * Debounced: the Custom IP textfield flushes partial values while typing.
	 */
	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<TSettings>): Promise<void> {
		if (!ev.action.isDial()) return;
		const action = ev.action;
		const settings = ev.payload.settings;
		rememberActionSettings(action.id, settings);
		this.scheduleRebind(action.id, async () => {
			this.noteDevicePick(settings);
			await this.bind(action, settings);
		});
	}

	/** Wire up live subscriptions and render the initial value. Idempotent. */
	private async bind(action: DialAction<TSettings>, rawSettings: TSettings): Promise<void> {
		const actionId = action.id;
		// See ToggleActionBase.bindKey: the generation must predate the first await.
		const generation = this.nextBindGeneration(actionId);
		const fresh = () => this.isCurrentBind(actionId, generation);
		const settings = await this.syncDeviceMemory(action, rawSettings);
		if (!fresh()) return;
		const host = resolveDeviceIp(settings);
		// Before the config check: a dial that lost its command still has a place on the
		// deck, and leaving it in the registry would let it claim a role it never draws.
		this.joinStrip(action, settings, host);
		const cfg = this.getDialConfig(settings);
		if (!cfg) {
			this.logger.warn("bind: no command configured, skipping");
			return;
		}
		// Drop stale subs/press-state on a repeated bind (no disappear).
		this.clearSubs(actionId);
		this.pressState.delete(actionId);
		// Before anything renders: the first feedback has to land against the layout it
		// was built for, or the panel items would be written to a layout without them.
		// A dial with no receiver goes back to its own layout even with the display
		// switched on — it has nothing to take part with, and leaving it on the panel
		// layout would strand whatever was last drawn there.
		await this.applyLayout(action, this.wantsPanelLayout(settings) && host !== undefined);
		if (!fresh()) return;
		if (!host) {
			this.logger.warn("bind: no device IP configured");
			fireAndLog(action.setFeedback({ title: UNCONFIGURED_TITLE, value: "" }), this.logger, "setFeedback");
			return;
		}
		const mgr = ConnectionManager.getInstance();

		const rerender = (raw: string) =>
			this.sendFeedback(action, cfg, this.buildFeedback(cfg, raw, settings, this.isPressOn(actionId, cfg)));

		this.trackSub(actionId, mgr.onCommandUpdate(host, cfg.command, rerender));
		// Power/reachability changed: redraw from the cached value (see the key bases).
		const repaint = (): void => {
			const cached = mgr.getCachedValue(host, cfg.command);
			if (cached !== undefined) rerender(cached);
			else this.sendFeedback(action, cfg, { title: "?", value: "" });
		};
		this.watchStatus(actionId, host, repaint);
		// The strip is 200x100, so the overlay composes at that size rather than at
		// the key's 144x144.
		this.watchTrackChanges(actionId, host, settings, repaint, {
			width: STRIP_SEGMENT_WIDTH,
			height: STRIP_HEIGHT,
		});
		// A neighbour appearing or disappearing changes this dial's role, and the role is
		// read at render time — so the only thing needed is a repaint.
		this.trackSub(
			actionId,
			getStripRegistry().onGroupChange(action.device.id, () => repaint()),
		);

		if (this.rerendersOnNameChange()) {
			this.watchNames(actionId, host, () => {
				const mainValue = mgr.getCachedValue(host, cfg.command);
				if (mainValue) rerender(mainValue);
			});
		}

		// Learned-name dials redraw when an FLD name event arrives, even though the
		// main SLI/LMD value is unchanged — re-render from the cached main value.
		for (const extra of this.extraRerenderCommands(cfg)) {
			if (extra === cfg.command || extra === cfg.pressCommand) continue;
			this.trackSub(
				actionId,
				mgr.onCommandUpdate(host, extra, () => {
					const mainValue = mgr.getCachedValue(host, cfg.command);
					if (mainValue) rerender(mainValue);
				}),
			);
		}

		if (cfg.pressCommand && cfg.pressCommand !== cfg.command) {
			this.trackSub(
				actionId,
				mgr.onCommandUpdate(host, cfg.pressCommand, (raw) => {
					this.pressState.set(actionId, raw);
					const mainValue = mgr.getCachedValue(host, cfg.command);
					if (mainValue) rerender(mainValue);
				}),
			);
			mgr.queryCommand(host, cfg.pressCommand)
				.then((val) => {
					// A stale continuation must not seed press state for a
					// newer bind (possibly a different host/press command).
					if (fresh()) this.pressState.set(actionId, val);
				})
				.catch((err) => this.logger.warn(`press query ${cfg.pressCommand} on ${host} failed: ${err}`));
		}

		this.bindExtras(action, cfg, settings, host, repaint);

		try {
			const value = await mgr.queryCommand(host, cfg.command);
			if (!fresh()) return; // a newer bind owns the dial now
			rerender(value);
		} catch (err) {
			this.logger.error(`bind: query ${cfg.command} on ${host} failed: ${err}`);
			if (!fresh()) return;
			// Degrade visibly; the next live update overwrites this.
			this.sendFeedback(action, cfg, { title: "?", value: "" });
		}
	}

	override async onWillDisappear(ev: WillDisappearEvent<TSettings>): Promise<void> {
		await super.onWillDisappear(ev);
		this.pressState.delete(ev.action.id);
		const deviceId = this.deviceIds.get(ev.action.id);
		// Leaving the group re-plans it, and the survivors repaint through onGroupChange.
		if (deviceId) getStripRegistry().remove(deviceId, ev.action.id);
		this.deviceIds.delete(ev.action.id);
		// Forgotten rather than kept: Stream Deck may put the dial back on its manifest
		// layout when it reappears, and believing a layout that is no longer applied
		// would leave the panel items writing into nothing. The remembered cover goes
		// with it, for the same reason.
		this.layouts.delete(ev.action.id);
		this.lastCover.delete(ev.action.id);
	}

	override async onDialRotate(ev: DialRotateEvent<TSettings>): Promise<void> {
		const cfg = this.getDialConfig(ev.payload.settings);
		if (!cfg) return;
		const host = resolveDeviceIp(ev.payload.settings);
		if (!host) {
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
			return;
		}
		const mgr = ConnectionManager.getInstance();
		const ticks = ev.payload.ticks;
		const param = ticks > 0 ? cfg.upParam : cfg.downParam;
		const count = Math.abs(ticks);
		try {
			// Once for the whole rotation, not per tick: waking takes seconds and the
			// ticks of one turn are a single user gesture.
			await this.wakeIfNeeded(host, cfg.command);
			for (let i = 0; i < count; i++) {
				await mgr.sendCommand(host, cfg.command, param);
			}
		} catch (err) {
			this.logger.error(`onDialRotate: ${cfg.command} ${param} on ${host} failed: ${err}`);
			// showAlert works on dials too (only showOk is keypad-only).
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
		}
	}

	/**
	 * What a press should actually send.
	 *
	 * Normally the configured parameter. A dial that declares both press values
	 * flips instead, and reads the current one first for the same reason a toggle
	 * key does: assuming "off" on a cold cache would send the on value and report
	 * success for a press that changed nothing.
	 */
	private async pressValue(
		host: string,
		cfg: DialConfig,
		pressCommand: string,
		pressParam: string,
	): Promise<string> {
		const onValue = cfg.pressOnValue;
		const offValue = cfg.pressOffValue;
		if (!onValue || !offValue) return pressParam;
		const mgr = ConnectionManager.getInstance();
		let current = mgr.getCachedValue(host, pressCommand);
		if (current === undefined) {
			try {
				current = await mgr.queryCommand(host, pressCommand);
			} catch (err) {
				// A press that cannot read is still better than no press: fall back to
				// the configured parameter rather than dropping the interaction.
				this.logger.warn(`onDialDown: could not read ${pressCommand} on ${host}: ${err}`);
				return pressParam;
			}
		}
		return nextToggleValue(current, { onValue, offValue });
	}

	override async onDialDown(ev: DialDownEvent<TSettings>): Promise<void> {
		const cfg = this.getDialConfig(ev.payload.settings);
		if (!cfg) return;
		const pressCommand = cfg.pressCommand ?? cfg.command;
		const pressParam = cfg.pressParam;
		if (!pressParam) {
			this.logger.warn(`onDialDown: no press parameter for ${pressCommand}, ignoring`);
			return;
		}
		const host = resolveDeviceIp(ev.payload.settings);
		if (!host) {
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
			return;
		}
		const mgr = ConnectionManager.getInstance();
		try {
			await this.wakeIfNeeded(host, pressCommand);
			const param = await this.pressValue(host, cfg, pressCommand, pressParam);
			await mgr.sendCommand(host, pressCommand, param);
			// Dials have no checkmark, but they do have the alert — so a press the
			// receiver is going to ignore still says so instead of looking fine.
			this.reportPress(ev.action, pressCommand);
		} catch (err) {
			this.logger.error(`onDialDown: ${pressCommand} ${pressParam} on ${host} failed: ${err}`);
			fireAndLog(ev.action.showAlert(), this.logger, "showAlert");
		}
	}
}
