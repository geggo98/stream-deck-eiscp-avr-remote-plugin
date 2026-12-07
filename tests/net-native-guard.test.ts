/** Crash marker and the Linux device-binding layer (koffi replaced by a fake loader). */
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	CRASH_MARKER_FILE,
	clearCrashMarker,
	guardedNative,
	readCrashMarker,
	setGuardDirectory,
} from "../src/adapter/net/native-guard.ts";
import { createDeviceBoundSocket, setKoffiPath, type KoffiLike } from "../src/adapter/net/native-linux.ts";

let dir: string;
const markerFile = () => join(dir, CRASH_MARKER_FILE);

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "net-guard-"));
	setGuardDirectory(dir);
});
afterEach(() => {
	setGuardDirectory(undefined);
	setKoffiPath(undefined);
	rmSync(dir, { recursive: true, force: true });
});

describe("guardedNative", () => {
	it("writes the marker before fn runs and deletes it afterwards", () => {
		let during: unknown;
		const r = guardedNative("socket()", () => {
			during = JSON.parse(readFileSync(markerFile(), "utf8"));
			return 7;
		});
		assert.deepEqual(r, { ok: true, value: 7 });
		assert.equal((during as { label: string }).label, "socket()");
		assert.equal((during as { pid: number }).pid, process.pid);
		assert.equal(existsSync(markerFile()), false);
	});

	it("rethrows what fn throws, and a thrown error is not a crash: marker removed", () => {
		assert.throws(() => guardedNative("x", () => { throw new Error("native said no"); }), /native said no/);
		assert.equal(existsSync(markerFile()), false);
	});

	it("refuses to run when the directory is not set, without calling fn", () => {
		setGuardDirectory(undefined);
		let ran = false;
		const r = guardedNative("x", () => (ran = true));
		assert.equal(r.ok, false);
		assert.equal(ran, false);
	});

	it("refuses to run when the directory cannot be made or written, without calling fn", () => {
		// A file where the directory should be: neither mkdir nor write can succeed.
		const blocker = join(dir, "blocker");
		writeFileSync(blocker, "x");
		setGuardDirectory(join(blocker, "sub"));
		let ran = false;
		const r = guardedNative("x", () => (ran = true));
		assert.deepEqual(r, { ok: false, kind: "guard-unavailable", detail: r.ok ? "" : r.detail });
		assert.equal(ran, false);
	});

	it("recreates the directory when a temp cleaner removed it while the plugin ran", () => {
		rmSync(dir, { recursive: true, force: true });
		const r = guardedNative("socket()", () => 5);
		assert.deepEqual(r, { ok: true, value: 5 });
		assert.equal(existsSync(markerFile()), false, "and the marker is deleted afterwards as always");
	});

	it("keeps the marker for the whole outer section when sections nest", () => {
		let afterInner = false;
		guardedNative("outer", () => {
			guardedNative("inner", () => 1);
			afterInner = existsSync(markerFile());
		});
		assert.equal(afterInner, true);
		assert.equal(existsSync(markerFile()), false);
	});

	it("a real crash leaves the marker behind (child process killed inside fn)", () => {
		const guard = new URL("../src/adapter/net/native-guard.ts", import.meta.url).href;
		const script = `import { setGuardDirectory, guardedNative } from ${JSON.stringify(guard)};
setGuardDirectory(${JSON.stringify(dir)});
guardedNative("setsockopt()", () => { process.kill(process.pid, "SIGKILL"); });`;
		const file = join(dir, "crash.mjs");
		writeFileSync(file, script);
		const child = spawnSync(process.execPath, [file], { timeout: 60_000 });
		assert.equal(child.signal, "SIGKILL", `child did not die as planned: ${child.stderr}`);
		const marker = readCrashMarker();
		assert.equal(marker?.label, "setsockopt()");
		assert.equal(marker?.pid, child.pid);
	});
});

describe("readCrashMarker / clearCrashMarker", () => {
	it("returns undefined without a marker or a directory", () => {
		assert.equal(readCrashMarker(), undefined);
		setGuardDirectory(undefined);
		assert.equal(readCrashMarker(), undefined);
	});

	it("treats a half-written marker as a crash, and clears it", () => {
		writeFileSync(markerFile(), '{"pid": 12');
		assert.equal(readCrashMarker()?.label, "unreadable");
		clearCrashMarker();
		assert.equal(readCrashMarker(), undefined);
		clearCrashMarker(); // already gone: must not throw
	});

	it("caps marker text read from disk", () => {
		writeFileSync(markerFile(), JSON.stringify({ pid: 1, time: "t", label: "x".repeat(5000) }));
		assert.equal(readCrashMarker()?.label.length, 64);
	});
});

interface Trace {
	events: string[];
	markerSeenDuring: boolean[];
}

/** A fake koffi whose libc records calls and checks the marker is present during each. */
function fakeKoffi(opts: { socketFd?: number; setsockoptRc?: number; errno?: number; funcThrows?: boolean } = {}) {
	const trace: Trace = { events: [], markerSeenDuring: [] };
	const seen = () => trace.markerSeenDuring.push(existsSync(markerFile()));
	const koffi: KoffiLike = {
		load() {
			seen();
			return {
				func(sig: string) {
					if (opts.funcThrows) throw new Error("symbol not found");
					return (...args: unknown[]) => {
						seen();
						trace.events.push(sig.split("(")[0]!.trim().split(" ")[1]! + `(${args.join(",")})`);
						if (sig.includes("socket(")) return opts.socketFd ?? 33;
						if (sig.includes("setsockopt(")) return opts.setsockoptRc ?? 0;
						return 0;
					};
				},
			};
		},
		errno: () => opts.errno ?? 0,
	};
	return { koffi, trace };
}

describe("createDeviceBoundSocket", () => {
	it("returns the fd; socket() and setsockopt() run under the marker with the measured constants", () => {
		const { koffi, trace } = fakeKoffi();
		const r = createDeviceBoundSocket("lan0", () => koffi);
		assert.deepEqual(r, { ok: true, fd: 33 });
		assert.deepEqual(trace.events, ["socket(2,1,0)", "setsockopt(33,1,25,lan0\0,5)"]);
		assert.ok(trace.markerSeenDuring.every(Boolean), "a native call ran without the marker");
		assert.equal(existsSync(markerFile()), false);
	});

	it("ENODEV (19) means no-such-device, and the fd is closed", () => {
		const { koffi, trace } = fakeKoffi({ setsockoptRc: -1, errno: 19 });
		const r = createDeviceBoundSocket("lan0", () => koffi);
		assert.equal(r.ok === false && r.kind, "no-such-device");
		assert.deepEqual(trace.events.at(-1), "close(33)");
	});

	it("any other errno is mechanism-failed, and the fd is closed", () => {
		for (const errno of [1, 13, 22, 0]) {
			const { koffi, trace } = fakeKoffi({ setsockoptRc: -1, errno });
			const r = createDeviceBoundSocket("lan0", () => koffi);
			assert.equal(r.ok === false && r.kind, "mechanism-failed", `errno ${errno}`);
			assert.deepEqual(trace.events.at(-1), "close(33)");
		}
	});

	it("closes the fd even when the guard refuses the close() section (no fd leak)", () => {
		const closed: number[] = [];
		const koffi: KoffiLike = {
			load: () => ({
				func(sig: string) {
					return (...args: unknown[]) => {
						if (sig.includes("socket(")) {
							// Between socket() and setsockopt() the marker directory becomes unusable.
							rmSync(dir, { recursive: true, force: true });
							writeFileSync(dir, "now a file");
							return 41;
						}
						if (sig.includes("close(")) closed.push(args[0] as number);
						return 0;
					};
				},
			}),
		};
		const r = createDeviceBoundSocket("lan0", () => koffi);
		assert.equal(r.ok === false && r.kind, "mechanism-failed");
		assert.deepEqual(closed, [41]);
	});

	it("a missing or failing koffi is mechanism-failed and never throws", () => {
		const loaders = [
			() => { throw new Error("Cannot find module 'koffi'"); },
			() => ({ load() { throw new Error("dlopen failed"); } }) as unknown as KoffiLike,
			() => fakeKoffi({ funcThrows: true }).koffi,
		];
		for (const l of loaders) {
			const r = createDeviceBoundSocket("lan0", l);
			assert.equal(r.ok === false && r.kind, "mechanism-failed");
		}
		assert.equal(existsSync(markerFile()), false, "a thrown error is not a crash");
	});

	it("the default loader fails cleanly when no koffi path was set or it does not resolve", () => {
		assert.equal(createDeviceBoundSocket("lan0").ok, false);
		setKoffiPath(join(dir, "nowhere.js"));
		const r = createDeviceBoundSocket("lan0");
		assert.equal(r.ok === false && r.kind, "mechanism-failed");
	});

	it("a refused guard means mechanism-failed and no native call", () => {
		setGuardDirectory(undefined);
		const { koffi, trace } = fakeKoffi();
		const r = createDeviceBoundSocket("lan0", () => koffi);
		assert.equal(r.ok === false && r.kind, "mechanism-failed");
		assert.deepEqual(trace.events, []);
	});

	it("a socket() failure is mechanism-failed", () => {
		const { koffi } = fakeKoffi({ socketFd: -1 });
		const r = createDeviceBoundSocket("lan0", () => koffi);
		assert.equal(r.ok === false && r.kind, "mechanism-failed");
	});

	it("names the kernel cannot hold are no-such-device without any native call", () => {
		const { koffi, trace } = fakeKoffi();
		assert.equal((createDeviceBoundSocket("x".repeat(16), () => koffi) as { kind: string }).kind, "no-such-device");
		assert.equal((createDeviceBoundSocket("x".repeat(15), () => koffi) as { ok: boolean }).ok, true);
		assert.equal((createDeviceBoundSocket("", () => koffi) as { kind: string }).kind, "no-such-device");
		assert.equal(trace.events.filter((e) => e.startsWith("socket")).length, 1);
	});
});
