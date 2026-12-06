/**
 * The Property Inspector "Auto-Discover" message handler.
 *
 * Split from discovery.ts because this part needs the Stream Deck SDK
 * (`streamDeck.ui`), and importing the SDK rotates its log files as a module
 * side effect. discovery.ts holds the SDK-free sweep and passive observer so
 * parallel test processes can import it without racing on that rotation.
 */
import { streamDeck, type SendToPluginEvent } from "@elgato/streamdeck";
import type { JsonValue } from "@elgato/utils";
import { type EiscpActionSettings, fireAndLog, resolveDeviceIp } from "../eiscp-base.ts";
import { runSweep } from "./discovery.ts";
import type { TrackedCommand } from "./name-store.ts";

/**
 * Handle the Property Inspector "Auto-Discover" button for a learned-name action
 * (key OR dial): run the sweep for `command`, learning each option's name, and
 * stream progress back to the visible PI. Shared by the input/mode key cyclers
 * and the input/mode dials — both controllers expose getSettings/showAlert
 * (showOk exists only on keys).
 */
export async function handleDiscoverMessage(
	ev: SendToPluginEvent<JsonValue, EiscpActionSettings>,
	command: TrackedCommand,
	log: { error(msg: string): void },
): Promise<void> {
	const payload = ev.payload as { action?: string } | null;
	if (!payload || typeof payload !== "object" || payload.action !== "discover") return;
	if (!ev.action.isKey() && !ev.action.isDial()) return;
	const action = ev.action;
	// Plugin -> PI messages go through the global UI controller (the currently
	// visible property inspector, i.e. this action's PI).
	const send = (m: JsonValue) =>
		fireAndLog(streamDeck.ui.sendToPropertyInspector(m), log, "sendToPropertyInspector");

	// The SDK invokes onSendToPlugin without awaiting or catching it, so anything
	// that rejects here escapes as an unhandled rejection. Route every SDK call
	// through fireAndLog / an explicit catch rather than a bare await.
	let settings: EiscpActionSettings;
	try {
		settings = await action.getSettings();
	} catch (err) {
		log.error(`discover: failed to read settings: ${err}`);
		send({ event: "discover", phase: "error", message: "Could not read action settings" });
		return;
	}
	const host = resolveDeviceIp(settings);

	if (!host) {
		send({ event: "discover", phase: "error", message: "No device IP configured" });
		if (action.isKey()) fireAndLog(action.showAlert(), log, "showAlert");
		return;
	}

	send({ event: "discover", phase: "start", command });
	try {
		const { count, options, named, interrupted, sourcePlaying } = await runSweep(host, command, (p) =>
			send({ event: "discover", phase: "progress", done: p.done, current: p.current }),
		);
		// Three different numbers, and conflating any two of them misreports the run:
		// `count` is steps taken, `options` is distinct options reached, `named` is how
		// many of those came back with a name. Steps exceed options whenever a code
		// broadcast misses its window — the recorded LMD sweep is 9 steps over 8 modes —
		// so the step count must not serve as the denominator either.
		//
		// `interrupted` is the fourth thing, and it changes what the other three *mean*:
		// a receiver that steers itself back to a playing input truncates the walk, and
		// the numbers then describe a short run that finished cleanly. Without it the PI
		// asks whether the receiver is switched on, about a receiver that is playing.
		// `sourcePlaying` is the fifth, and it is the difference between a fault and a
		// precondition: a mode sweep over a playing source reads nothing *by design*, and
		// without saying so the panel asks whether the receiver is switched on.
		send({ event: "discover", phase: "done", count, options, named, interrupted, sourcePlaying });
		// showOk is Keypad-only; dials report status via the PI messages.
		if (action.isKey()) fireAndLog(action.showOk(), log, "showOk");
	} catch (err) {
		log.error(`discover sweep failed: ${err}`);
		send({ event: "discover", phase: "error", message: String(err) });
		if (action.isKey()) fireAndLog(action.showAlert(), log, "showAlert");
	}
}
