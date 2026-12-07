/**
 * Crash marker for native code.
 *
 * A crash inside a foreign call kills the whole process; no `catch` runs and
 * nothing can be logged. The only trace that survives is a file written
 * *before* the call. So: write the marker synchronously, run the call, delete
 * the marker. A marker still there at the next start means the process died
 * inside the call.
 *
 * Without a writable directory the section is **refused**, not run unguarded:
 * an unguarded crash would loop forever, because nothing could ever record it.
 */
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CRASH_MARKER_FILE = "native-binding.crash-marker.json";

export interface CrashMarker {
	pid: number;
	/** ISO timestamp. */
	time: string;
	label: string;
}

export type GuardResult<T> = { ok: true; value: T } | { ok: false; kind: "guard-unavailable"; detail: string };

let directory: string | undefined;
let depth = 0;

/** The plugin entry point decides where; the adapter must not know the SDK's paths. */
export function setGuardDirectory(dir: string | undefined): void {
	directory = dir;
}

function markerPath(): string | undefined {
	return directory === undefined ? undefined : join(directory, CRASH_MARKER_FILE);
}

/**
 * Run a synchronous native section under the marker. Rethrows whatever `fn`
 * throws (after deleting the marker: a thrown error is not a crash).
 */
export function guardedNative<T>(label: string, fn: () => T): GuardResult<T> {
	const path = markerPath();
	if (path === undefined) return { ok: false, kind: "guard-unavailable", detail: "no marker directory set" };

	// A nested section runs inside the outer one's marker; deleting it early
	// would unguard the rest of the outer section.
	const outermost = depth === 0;
	if (outermost) {
		const marker: CrashMarker = { pid: process.pid, time: new Date().toISOString(), label };
		try {
			// A temp cleaner may have removed the (empty) directory since the plugin started.
			mkdirSync(directory!, { recursive: true, mode: 0o700 });
			writeFileSync(path, JSON.stringify(marker));
		} catch (error) {
			return { ok: false, kind: "guard-unavailable", detail: `cannot write marker: ${(error as Error).message}` };
		}
	}
	depth++;
	try {
		return { ok: true, value: fn() };
	} finally {
		depth--;
		if (outermost) {
			try {
				unlinkSync(path);
			} catch {
				/* already gone; a failed delete must not mask fn's result */
			}
		}
	}
}

/** The leftover marker from a previous run, or undefined. An unreadable one still counts as a crash. */
export function readCrashMarker(): CrashMarker | undefined {
	const path = markerPath();
	if (path === undefined) return undefined;
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
	try {
		const raw = JSON.parse(text) as Partial<CrashMarker>;
		return {
			pid: typeof raw.pid === "number" ? raw.pid : -1,
			time: typeof raw.time === "string" ? raw.time.slice(0, 64) : "",
			label: typeof raw.label === "string" ? raw.label.slice(0, 64) : "unknown",
		};
	} catch {
		// Half-written because the process died mid-write.
		return { pid: -1, time: "", label: "unreadable" };
	}
}

/** Delete the marker; call only after the crash flag has been persisted. */
export function clearCrashMarker(): void {
	const path = markerPath();
	if (path === undefined) return;
	try {
		unlinkSync(path);
	} catch {
		/* nothing to clear */
	}
}
