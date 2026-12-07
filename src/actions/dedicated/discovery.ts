/**
 * Name discovery: a centralized passive observer plus an active sweep.
 *
 * Passive: registers ONE observer on the ConnectionManager that feeds every
 * SLI/LMD/FLD message into the name store, so the receiver's own option names
 * are learned whenever the device is used (front panel, remote, or plugin),
 * regardless of which actions are placed.
 *
 * Active: runSweep() cycles a command with UP until it wraps, letting the
 * passive observer learn each option's name, then restores the original value.
 * The sweep state machine itself is SDK-free (see sweep.ts); this file wires
 * in the real ConnectionManager, name store, timer and logger. It is SDK-free
 * too, so tests can import it; the Property Inspector handler that needs the
 * SDK lives in discover-message.ts (importing the SDK rotates its log files as a
 * side effect, which races between parallel test processes).
 */
import { ConnectionManager } from "../../adapter/eiscp/connection-manager.ts";
import { decodeDisplayText, type EiscpActionSettings, fireAndLog, resolveDeviceIp } from "../eiscp-base.ts";
import { DEDICATED_SPECS, type DedicatedSpec, type DialSpec, type ToggleSpec } from "./catalog.ts";
import { parseFldLevel, parseFldState } from "./fld-state.ts";
import { scopedLogger } from "../../adapter/logging.ts";
import {
	hasLearnedName,
	nameFor,
	noteChange,
	noteDisplayChange,
	noteFld,
	recordSli,
	setSliSweeping,
	type TrackedCommand,
} from "./name-store.ts";
import { runSweep as runSweepWithDeps, type SweepDeps, type SweepProgress } from "./sweep.ts";

export type { SweepProgress } from "./sweep.ts";

const logger = scopedLogger("Discovery");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let registered = false;

/**
 * Toggles whose state the receiver only ever admits on its front panel.
 *
 * Computed once: the catalog is a frozen literal, and this runs inside the FLD
 * branch of the message observer, which sees every display update — including the
 * ~1 800 frames a second a cover-art transfer produces.
 */
// Widened to the interface the way toggleCfg does it, so the optional fldState is
// reachable on the catalog literals that omit it.
const FLD_STATE_TOGGLES: readonly ToggleSpec[] = (DEDICATED_SPECS as readonly DedicatedSpec[])
	.filter((spec): spec is ToggleSpec => spec.kind === "toggle")
	.filter((spec) => spec.fldState !== undefined);

/** Dials whose level the receiver likewise only admits on its front panel. */
const FLD_VALUE_DIALS: readonly DialSpec[] = (DEDICATED_SPECS as readonly DedicatedSpec[])
	.filter((spec): spec is DialSpec => spec.kind === "dial")
	.filter((spec) => spec.fldValue !== undefined);

/**
 * Correct a toggle's believed state from a line of display text.
 *
 * Publishing into the ConnectionManager rather than rendering directly is the
 * point: `onKeyDown` decides which way to flip from the *cached* value, so a fix
 * that only repainted the key would leave the next press sending the wrong value
 * — the key would look right and then behave wrong, which is worse than either.
 */
function applyFldState(mgr: ConnectionManager, host: string, parameter: string): void {
	if (FLD_STATE_TOGGLES.length === 0 && FLD_VALUE_DIALS.length === 0) return;
	const text = decodeDisplayText(parameter);
	if (!text) return;
	for (const spec of FLD_STATE_TOGGLES) {
		const state = parseFldState(text, spec.fldState!);
		if (state === undefined) continue;
		mgr.publishDerivedValue(host, spec.command, state === "on" ? spec.onValue : spec.offValue);
	}
	for (const spec of FLD_VALUE_DIALS) {
		const level = parseFldLevel(text, spec.fldValue!);
		if (level === undefined) continue;
		// Two digits, because that is the only form the wire uses: the receiver
		// reports "02" and refuses the single-digit `SPR 1` outright, so publishing
		// "2" would seed the cache with a value no set could ever produce.
		mgr.publishDerivedValue(host, spec.command, String(level).padStart(2, "0"));
	}
}

/** Register the always-on passive observer (idempotent). */
export function register(mgr: ConnectionManager): void {
	if (registered) return;
	registered = true;
	mgr.addMessageObserver((host, command, parameter) => {
		if (command === "SLI" || command === "LMD") {
			noteChange(host, command, parameter);
		} else if (command === "FLD") {
			noteFld(host, parameter);
			// The same text, read a second way and for a different purpose: noteFld
			// asks "is this an option's name?", this asks "is this a setting the
			// receiver refuses to report?". They cannot be merged — the name store
			// wants text it can attribute to a code it already saw, and this wants
			// text no code will ever follow.
			applyFldState(mgr, host, parameter);
		} else {
			// Volume, tone, mute and friends push the input readout off the display;
			// the name store has to know so it does not learn their text as an input
			// name (see noteDisplayChange). The parameter comes along because the
			// readout ends in the volume, which is how a track title that happens to
			// end in a digit is told apart from an input name.
			noteDisplayChange(host, command, parameter);
		}
	});
	logger.info("passive name discovery registered");
}

/** The sweep's real side effects: ConnectionManager I/O, name store, timers, logging. */
function realSweepDeps(): SweepDeps {
	const mgr = ConnectionManager.getInstance();
	return {
		send: (host, command, param) => mgr.sendCommand(host, command, param),
		query: (host, command) => mgr.queryCommand(host, command),
		getCached: (host, command) => mgr.getCachedValue(host, command),
		sleep,
		nameFor,
		recordSli,
		hasLearnedName,
		setSliSweeping,
		log: logger,
	};
}

/**
 * Sweeps currently running, keyed by `host:command`.
 *
 * A sweep sends up to 60 steps, each waiting up to 3 s plus a settle delay, so
 * one run can manipulate the receiver for minutes. The PI's confirm dialog is no
 * protection — anything with PI access can send the message directly, and there
 * was no debounce, per-host lock or concurrency counter. Overlapping sweeps on
 * one host fight over the receiver state and over the shared `sliSweeping` flag,
 * whose first `finally` clears it for all of them, and each then "restores" its
 * own captured start value.
 */
const activeSweeps = new Set<string>();

/** Raised when a sweep is requested for a host/command that is already sweeping. */
export class SweepInProgressError extends Error {
	constructor(host: string, command: TrackedCommand) {
		super(`A ${command} discovery sweep is already running for ${host}`);
		this.name = "SweepInProgressError";
	}
}

/**
 * "Available-now" sweep: cycle `command` with UP until it returns to the start
 * (or a safety cap), learning each option's name passively, then restore the
 * original value. Disruptive — only call on explicit user request.
 *
 * @throws SweepInProgressError when one is already running for this
 * host/command, rather than starting a second one that would corrupt both.
 */
export async function runSweep(
	host: string,
	command: TrackedCommand,
	onProgress?: (p: SweepProgress) => void,
): Promise<{ count: number; options: number; named: number; interrupted: boolean; sourcePlaying: boolean }> {
	const key = `${host}:${command}`;
	if (activeSweeps.has(key)) throw new SweepInProgressError(host, command);
	activeSweeps.add(key);
	try {
		return await runSweepWithDeps(host, command, onProgress, realSweepDeps());
	} finally {
		activeSweeps.delete(key);
	}
}
