/**
 * Network interface binding in the plugin's global settings, and everything the
 * Property Inspector may ask about it. SDK-free: the SDK-facing glue is in
 * `pi-wake.ts`, and every dependency of the logic below is injected, so the
 * rules are testable without a Stream Deck.
 *
 * Three jobs:
 * - **Persistence.** `GlobalSettings.networkBinding` is read only through the
 *   defensive parser and written only through `updateGlobalSettings` (the shared
 *   funnel; see its doc comment). The sdpi `global` attribute is not used, for the
 *   reason given in `pi-wake.ts`.
 * - **Crash recovery.** A marker file left by the native code means the last
 *   process died inside a foreign call; the native mode is then switched off
 *   until the user switches it on again.
 * - **The PI protocol.** `getNetworkBinding`, `setNetworkBinding`,
 *   `reenableNativeBinding`; each is answered with one `networkBinding` message
 *   carrying the value *as stored*.
 */
import type { JsonValue } from "@elgato/utils";
import {
	parseBindingSettings,
	type NativeDisabled,
	type NetworkBindingSettings,
} from "../adapter/net/binding-settings.ts";
import { scopedLogger } from "../adapter/logging.ts";
import {
	listCandidateInterfaces,
	mechanismFor,
	type BindMechanism,
	type CandidateInterface,
	type InterfaceTable,
} from "../adapter/net/resolve.ts";
import { reportBindStatus, type BindStatus } from "../adapter/net/status.ts";
import type { CrashMarker } from "../adapter/net/native-guard.ts";
import { getCachedGlobalSettings, setCachedGlobalSettings, updateGlobalSettings, type GlobalSettings } from "./eiscp-base.ts";

const log = scopedLogger("net-binding-settings");

/** Message names, shared with ui/eiscp-pi.js. */
export const GET_NETWORK_BINDING_EVENT = "getNetworkBinding";
export const SET_NETWORK_BINDING_EVENT = "setNetworkBinding";
export const REENABLE_NATIVE_BINDING_EVENT = "reenableNativeBinding";
/** The one event name every answer carries. */
export const NETWORK_BINDING_REPLY_EVENT = "networkBinding";

// --- persistence ------------------------------------------------------------

/** The stored settings, safe to act on whatever the file contains. */
export function networkBindingSettings(gs: GlobalSettings = getCachedGlobalSettings()): NetworkBindingSettings {
	return parseBindingSettings(gs.networkBinding);
}

/** Plain JSON for the settings file (the typed form is not assignable to `JsonValue`). */
export function toStorable(settings: NetworkBindingSettings): JsonValue {
	const out: { [key: string]: JsonValue } = {
		mode: settings.mode,
		interfaces: [...settings.interfaces],
		onNoneAvailable: settings.onNoneAvailable,
	};
	if (settings.nativeDisabled) {
		out.nativeDisabled = { at: settings.nativeDisabled.at, reason: settings.nativeDisabled.reason };
	}
	return out;
}

let onBindingChanged: (() => void) | undefined;

/**
 * Called after a change that alters what the next socket will do, so the plugin
 * can drop the connections it holds. Injected by plugin.ts; this module must
 * not know the ConnectionManager.
 */
export function setNetworkBindingChangeHandler(fn: (() => void) | undefined): void {
	onBindingChanged = fn;
}

function notifyChanged(): void {
	try {
		onBindingChanged?.();
	} catch (err) {
		log.error(`binding change handler failed: ${err}`);
	}
}

/**
 * The stored settings arrived (late). Sockets made before that read an empty cache,
 * i.e. `system`, so with a non-system binding they must be dropped and made again.
 * @returns whether the change handler was called.
 */
export function notifyBindingSettingsLoaded(gs: GlobalSettings): boolean {
	if (networkBindingSettings(gs).mode === "system") return false;
	notifyChanged();
	return true;
}

/**
 * The stored settings could not be read, so the chosen interface is unknown and every
 * connection uses system routing. Decision of the user (2026-12-06): keep trying to
 * connect, and say so loudly, rather than block every connection until a load that may
 * never succeed. The warning reaches the log (once) and the Advanced panel's status.
 */
export function reportSettingsLoadFailure(): void {
	reportBindStatus({
		mode: "system",
		native: "not-needed",
		warning:
			"the stored settings could not be loaded, so a chosen network interface is not applied; using system routing",
	});
}

function same(a: NetworkBindingSettings, b: NetworkBindingSettings): boolean {
	return JSON.stringify(toStorable(a)) === JSON.stringify(toStorable(b));
}

/**
 * Persist the user's choice. The crash flag is not the PI's to set or clear
 * here: it is carried over from what is stored.
 *
 * @returns whether anything changed (and so whether the connections were dropped).
 */
export async function setNetworkBinding(next: NetworkBindingSettings): Promise<boolean> {
	let changed = false;
	try {
		await updateGlobalSettings((current) => {
			const before = networkBindingSettings(current);
			const merged: NetworkBindingSettings = { ...next };
			delete merged.nativeDisabled;
			if (before.nativeDisabled) merged.nativeDisabled = before.nativeDisabled;
			if (same(before, merged)) return undefined;
			changed = true;
			return { ...current, networkBinding: toStorable(merged) };
		});
	} finally {
		// A failed write still leaves the new value in the cache (see
		// updateGlobalSettings), and the cache is what the next connect reads.
		if (changed) notifyChanged();
	}
	return changed;
}

/** Clear the crash flag: the user wants the native mode back. */
export async function reenableNativeBinding(): Promise<boolean> {
	let changed = false;
	try {
		await updateGlobalSettings((current) => {
			const before = networkBindingSettings(current);
			if (!before.nativeDisabled) return undefined;
			const after: NetworkBindingSettings = { ...before };
			delete after.nativeDisabled;
			changed = true;
			return { ...current, networkBinding: toStorable(after) };
		});
	} finally {
		if (changed) notifyChanged();
	}
	return changed;
}

/** Same as `networkBindingSettings(gs)` with the crash flag set. */
function withNativeDisabled(gs: GlobalSettings, disabled: NativeDisabled): GlobalSettings {
	return { ...gs, networkBinding: toStorable({ ...networkBindingSettings(gs), nativeDisabled: disabled }) };
}

/** Persist the crash flag. Always writes: the in-memory copy was set first. */
export function persistNativeDisabled(disabled: NativeDisabled): Promise<void> {
	return updateGlobalSettings((current) => withNativeDisabled(current, disabled));
}

/** Put the crash flag into the settings cache at once, before anything can connect. */
export function markNativeDisabledInMemory(disabled: NativeDisabled): void {
	setCachedGlobalSettings(withNativeDisabled(getCachedGlobalSettings(), disabled));
}

// --- crash recovery ---------------------------------------------------------

export interface CrashRecoveryDeps {
	/** Whether the global settings were read successfully this session. */
	settingsLoaded: boolean;
	readMarker(): CrashMarker | undefined;
	clearMarker(): void;
	/** Make the flag effective now, synchronously (see below). */
	applyInMemory(disabled: NativeDisabled): void;
	/** Write the flag to the settings file. */
	persist(disabled: NativeDisabled): Promise<void>;
	now(): Date;
	log: { warn(message: string): void };
}

export type CrashRecoveryOutcome = "none" | "flagged" | "kept";

/**
 * Turn a leftover crash marker into a persistent "native mode disabled" flag.
 *
 * Order is the whole point: the flag is persisted first and the marker deleted
 * afterwards, so a failure in between leaves the marker for the next start
 * instead of losing the only evidence. The flag is also applied in memory
 * *before* the write: a native section writes (and then deletes) the same marker
 * file, so a connect that ran native code in the meantime would erase the
 * evidence of the crash.
 *
 * If the settings could not be loaded the marker stays: we do not know what is in
 * the settings, and writing over them is worse than waiting one more start.
 * Never throws.
 */
export async function recoverFromNativeCrash(deps: CrashRecoveryDeps): Promise<CrashRecoveryOutcome> {
	try {
		const marker = deps.readMarker();
		if (!marker) return "none";
		if (!deps.settingsLoaded) {
			deps.log.warn(
				"a native-binding crash marker is present, but the settings could not be loaded; keeping the marker for the next start",
			);
			return "kept";
		}
		const at = deps.now().toISOString();
		const where = marker.label ? ` during "${marker.label}"` : "";
		const when = marker.time ? ` (started ${marker.time})` : "";
		const reason = `the previous plugin process stopped inside native interface-binding code${where}${when}`;
		const disabled: NativeDisabled = { at, reason };
		deps.applyInMemory(disabled);
		try {
			await deps.persist(disabled);
		} catch (err) {
			deps.log.warn(`could not persist the native-binding crash flag, keeping the marker: ${err}`);
			return "kept";
		}
		deps.clearMarker();
		deps.log.warn(`native interface binding is disabled: ${reason}. Re-enable it in the Advanced settings.`);
		return "flagged";
	} catch (err) {
		try {
			deps.log.warn(`native-binding crash check failed: ${err}`);
		} catch {
			/* nothing left to do */
		}
		return "kept";
	}
}

// --- the PI protocol --------------------------------------------------------

export interface NetworkBindingDeps {
	read(): NetworkBindingSettings;
	write(next: NetworkBindingSettings): Promise<boolean>;
	reenable(): Promise<boolean>;
	interfaces(): InterfaceTable;
	status(): BindStatus;
	platform(): string;
	/** The asking action's receiver, from its remembered settings; undefined if unknown. */
	host(): string | undefined;
}

export interface NetworkBindingReply {
	event: typeof NETWORK_BINDING_REPLY_EVENT;
	/** As stored, i.e. including `nativeDisabled`. */
	settings: JsonValue;
	/** Choosable interfaces; the one on the receiver's subnet comes first. */
	candidates: CandidateInterface[];
	/** Name of the suggested first choice for the asking action's receiver. */
	suggested?: string;
	status: JsonValue;
	mechanism: BindMechanism;
	/** Set when the request was refused; nothing was written. */
	error?: string;
}

/** Reject anything the parser would silently turn into `system`. */
function parseIncoming(value: unknown): NetworkBindingSettings | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	const raw = { ...(value as Record<string, unknown>) };
	// The crash flag is a fact about the native code; the PI cannot set it.
	delete raw.nativeDisabled;
	if (raw.mode !== "system" && raw.mode !== "priority" && raw.mode !== "pinned") return undefined;
	const parsed = parseBindingSettings(raw);
	// The parser falls back to `system` for an invalid value; a request that asked
	// for something else and got `system` was invalid.
	if (parsed.mode !== raw.mode) return undefined;
	return parsed;
}

/**
 * Answer one PI message. `undefined` means it was not ours.
 * Never rejects: a failed write is answered with the stored value and an error.
 */
export async function handleNetworkBindingPayload(
	payload: unknown,
	deps: NetworkBindingDeps,
): Promise<NetworkBindingReply | undefined> {
	if (typeof payload !== "object" || payload === null) return undefined;
	const { event, value } = payload as { event?: unknown; value?: unknown };
	if (
		event !== GET_NETWORK_BINDING_EVENT &&
		event !== SET_NETWORK_BINDING_EVENT &&
		event !== REENABLE_NATIVE_BINDING_EVENT
	) {
		return undefined;
	}

	let error: string | undefined;
	if (event === SET_NETWORK_BINDING_EVENT) {
		const next = parseIncoming(value);
		if (!next) {
			error = "invalid network binding settings; nothing was saved";
			log.warn(error);
		} else {
			try {
				await deps.write(next);
			} catch (err) {
				error = "the settings could not be saved";
				log.error(`${error}: ${err}`);
			}
		}
	} else if (event === REENABLE_NATIVE_BINDING_EVENT) {
		try {
			await deps.reenable();
		} catch (err) {
			error = "the native binding could not be re-enabled";
			log.error(`${error}: ${err}`);
		}
	}

	const candidates = listCandidateInterfaces(deps.interfaces(), deps.host());
	const reply: NetworkBindingReply = {
		event: NETWORK_BINDING_REPLY_EVENT,
		settings: toStorable(deps.read()),
		candidates,
		status: deps.status() as unknown as JsonValue,
		mechanism: mechanismFor(deps.platform()),
	};
	const suggested = candidates.find((c) => c.suggested);
	if (suggested) reply.suggested = suggested.name;
	if (error) reply.error = error;
	return reply;
}
