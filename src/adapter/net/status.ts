/**
 * What the interface binding is doing right now, for the Property Inspector.
 *
 * Module-level state, because the sockets that report it are created all over
 * the adapter. Warnings are logged once per distinct message: a connection is
 * retried every few seconds while a receiver is offline, and a warning per
 * attempt would bury the log.
 */
import { scopedLogger } from "../logging.ts";
import type { BindingMode } from "./binding-settings.ts";
import type { BindMechanism } from "./resolve.ts";

const log = scopedLogger("net-binding");

export type NativeStatus = "not-needed" | "ok" | "unavailable" | "disabled";

export interface BindStatus {
	mode: BindingMode;
	active?: { name: string; address: string; mechanism: BindMechanism };
	native: NativeStatus;
	lastWarning?: string;
	lastWarningAt?: string;
}

export interface BindStatusUpdate {
	mode: BindingMode;
	active?: BindStatus["active"];
	native: NativeStatus;
	warning?: string;
}

/** Distinct messages remembered; the set is bounded because interface names come from settings. */
const MAX_SEEN_WARNINGS = 50;
const seenWarnings = new Set<string>();

let status: BindStatus = { mode: "system", native: "not-needed" };

export function getBindStatus(): BindStatus {
	return { ...status, ...(status.active ? { active: { ...status.active } } : {}) };
}

export function reportBindStatus(update: BindStatusUpdate): void {
	const next: BindStatus = { mode: update.mode, native: update.native };
	if (update.active) next.active = update.active;
	// A bind that worked supersedes an older failure; otherwise the panel shows
	// "In use: en0" and, below it, the warning from the outage that is over.
	const recovered = update.active !== undefined && update.warning === undefined;
	if (status.lastWarning !== undefined && !recovered) {
		next.lastWarning = status.lastWarning;
		next.lastWarningAt = status.lastWarningAt!;
	}
	if (update.warning !== undefined) {
		next.lastWarning = update.warning;
		next.lastWarningAt = new Date().toISOString();
		if (!seenWarnings.has(update.warning)) {
			if (seenWarnings.size >= MAX_SEEN_WARNINGS) seenWarnings.clear();
			seenWarnings.add(update.warning);
			log.warn(update.warning);
		}
	}
	status = next;
}

/** Forget everything, e.g. when the settings change. */
export function resetBindStatus(): void {
	status = { mode: "system", native: "not-needed" };
	seenWarnings.clear();
}
