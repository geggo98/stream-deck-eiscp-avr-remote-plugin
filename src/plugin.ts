import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import streamDeck from "@elgato/streamdeck";

import { EiscpButtonAction } from "./actions/eiscp-button";
import { EiscpToggleAction } from "./actions/eiscp-toggle";
import { EiscpDialAction } from "./actions/eiscp-dial";
import { EiscpDialIndicatorAction } from "./actions/eiscp-dial-indicator";
import { NowPlayingDialAction } from "./actions/now-playing-dial";
import { DEDICATED_ACTIONS } from "./actions/dedicated/index";
import {
	areGlobalSettingsLoaded,
	coverOverHttpEnabled,
	getCachedGlobalSettings,
	type GlobalSettings,
	markGlobalSettingsLoaded,
	setCachedGlobalSettings,
	setGlobalSettingsWriter,
} from "./actions/eiscp-base";
import * as nameStore from "./actions/dedicated/name-store";
import { register as registerDiscovery } from "./actions/dedicated/discovery";
import { ConnectionManager } from "./adapter/eiscp/connection-manager";
import { getDeviceStatusTracker } from "./adapter/eiscp/device-status";
import { setCoverHttpPolicy } from "./adapter/eiscp/now-playing";
import { setAdapterLogger } from "./adapter/logging";
import {
	markNativeDisabledInMemory,
	notifyBindingSettingsLoaded,
	networkBindingSettings,
	persistNativeDisabled,
	recoverFromNativeCrash,
	reportSettingsLoadFailure,
	setNetworkBindingChangeHandler,
} from "./actions/network-binding";
import { setBindingSettingsProvider } from "./adapter/net/index";
import { setKoffiPath } from "./adapter/net/native-linux";
import { clearCrashMarker, readCrashMarker, setGuardDirectory } from "./adapter/net/native-guard";
import { resetBindStatus } from "./adapter/net/status";

// TRACE makes the SDK dump every WebSocket frame, which means complete settings
// objects, LAN IPs and the whole learned-name map land in the plugin's log files
// (up to 10x50 MB, plaintext, and routinely attached to bug reports). Opt in via
// EISCP_DEBUG for local debugging; ship at INFO.
//
// **`"trace"` is unreachable in a release build, and asking for it silently gave
// INFO** — so `EISCP_DEBUG=1` on anything `npm run build` produced did nothing at
// all. The SDK builds the plugin logger with `minimumLevel: isDebugMode() ? "trace"
// : "debug"`, `isDebugMode()` is true only when the process was launched with
// `--inspect` (i.e. only under `npm run watch`, which writes `Nodejs.Debug:
// "enabled"`), and `Logger.setLevel` does not clamp an out-of-range level — it
// *resets to `"info"`*. So the honest ceiling off the watch loop is `"debug"`, and
// anything that has to be visible in a shipped build belongs at INFO.
//
// Verified against the SDK's own logger with both option sets: release +
// setLevel("trace") -> "info"; release + setLevel("debug") -> "debug"; watch +
// setLevel("trace") -> "trace".
const requestedLevel = process.env.EISCP_LOG_LEVEL ?? (process.env.EISCP_DEBUG ? "debug" : "info");
streamDeck.logger.setLevel(requestedLevel as Parameters<typeof streamDeck.logger.setLevel>[0]);

// Node runs with unhandled rejections fatal, and the SDK's own safety net is a
// `process.once("uncaughtException", …)` — so it absorbs exactly one escaped
// error and the *second* one kills the plugin, taking every button on the deck
// with it. A remote peer or a rejected SDK call should never be able to do that,
// so keep the process alive and leave a breadcrumb instead. Deliberately not
// re-thrown: a dead plugin is strictly worse than a logged fault.
process.on("unhandledRejection", (reason) => {
	streamDeck.logger.error(
		`Unhandled promise rejection (plugin kept running): ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`,
	);
});
process.on("uncaughtException", (err) => {
	streamDeck.logger.error(`Uncaught exception (plugin kept running): ${err.stack ?? err.message}`);
});

// The adapter layer must not import the SDK (its log rotation is an import
// side effect that races in parallel test processes); wire its logging here.
setAdapterLogger(streamDeck.logger);

// Generic, fully-configurable actions (advanced).
streamDeck.actions.registerAction(new EiscpButtonAction());
streamDeck.actions.registerAction(new EiscpToggleAction());
streamDeck.actions.registerAction(new EiscpDialAction());
streamDeck.actions.registerAction(new EiscpDialIndicatorAction());
streamDeck.actions.registerAction(new NowPlayingDialAction());

// Pre-built, ready-to-drop actions (Power, Mute, Volume, Next Input, ...).
for (const dedicated of DEDICATED_ACTIONS) {
	streamDeck.actions.registerAction(dedicated);
}

// Keep the cached global settings fresh (used by resolveDeviceIp + name persistence).
streamDeck.settings.onDidReceiveGlobalSettings<GlobalSettings>((ev) => setCachedGlobalSettings(ev.settings));
// The SDK binding for the shared write funnel (updateGlobalSettings); injected so
// the settings module itself stays SDK-free.
setGlobalSettingsWriter((gs) => streamDeck.settings.setGlobalSettings(gs));

// The cover-over-HTTP switch lives in the global settings (action layer); inject the
// read so the adapter stays independent of it, like the logger and the settings writer.
setCoverHttpPolicy(() => coverOverHttpEnabled());

// Opt-in network interface binding. All of this is inert in the default `system`
// mode; it has to be wired before anything can connect.
//
// - Crash marker directory: a native section writes a marker file before it runs and
//   deletes it afterwards. It lives under the temp directory, named after the plugin.
//   The adapter must not know the SDK's paths, and refuses native sections when no
//   writable directory was set, so a failure here only disables the native path.
// - koffi ships next to the bundle (`<plugin dir>/native/koffi/index.cjs`, the bundle is
//   `<plugin dir>/bin/plugin.js`); it is loaded lazily and only on Linux in a non-system mode.
// - The settings provider reads the cache, so a change takes effect at the next connect.
try {
	const markerDir = join(tmpdir(), "de.schwetschke.sd.eiscp-avr-remote");
	mkdirSync(markerDir, { recursive: true, mode: 0o700 });
	setGuardDirectory(markerDir);
} catch (err) {
	streamDeck.logger.warn(`native-binding crash marker directory unavailable; native binding stays off: ${err}`);
}
try {
	setKoffiPath(fileURLToPath(new URL("../native/koffi/index.cjs", import.meta.url)));
} catch (err) {
	streamDeck.logger.warn(`could not locate the bundled koffi: ${err}`);
}
setBindingSettingsProvider(() => networkBindingSettings(getCachedGlobalSettings()));
// A changed binding only applies to sockets made afterwards, so drop the live ones;
// the status tracker and name discovery recover through their normal reconnect/backoff.
setNetworkBindingChangeHandler(() => {
	resetBindStatus();
	ConnectionManager.getInstance().reconnectAll();
});

// Always-on passive name discovery (learns option names from the receiver's display).
registerDiscovery(ConnectionManager.getInstance());

// Power/reachability tracking for the deck display. Started here so its message
// observer is attached before the first frame can arrive; the per-host heartbeat
// only runs while an action is actually watching that receiver.
getDeviceStatusTracker();

streamDeck.connect();

// Load persisted device IP + learned names once connected.
streamDeck.settings
	.getGlobalSettings<GlobalSettings>()
	.then((gs) => {
		setCachedGlobalSettings(gs);
		nameStore.load(gs.names);
		// The user's own names and the codes each receiver reported: the same subject,
		// persisted in the same write, restored in the same breath.
		nameStore.loadOverrides(gs.nameOverrides);
		nameStore.loadSeenCodes(gs.seenCodes);
		// Only now may anything write the global settings back: until this point
		// the cache every writer merges over is empty (see whenGlobalSettingsLoaded).
		markGlobalSettingsLoaded();
		// Synchronously after the gate opens, so nothing connects (and so nothing
		// overwrites the marker) in between.
		// After the recovery, so a freshly set crash flag is already in force; connections
		// made before the settings arrived used system routing and are made again.
		return recoverNativeCrash(true).then(() => notifyBindingSettingsLoaded(gs));
	})
	.catch((err) => {
		streamDeck.logger.error(`Failed to load global settings: ${err}`);
		if (!areGlobalSettingsLoaded()) reportSettingsLoadFailure();
		// Keep a leftover marker: without the settings the flag cannot be persisted.
		return recoverNativeCrash(false);
	});

/** Never rejects; see recoverFromNativeCrash. */
function recoverNativeCrash(settingsLoaded: boolean): Promise<unknown> {
	return recoverFromNativeCrash({
		settingsLoaded: settingsLoaded && areGlobalSettingsLoaded(),
		readMarker: readCrashMarker,
		clearMarker: clearCrashMarker,
		applyInMemory: markNativeDisabledInMemory,
		persist: persistNativeDisabled,
		now: () => new Date(),
		log: streamDeck.logger,
	});
}
