/**
 * Interface binding: settings parser, resolver, and `makeBoundSocket`.
 * The interface table, the platform and the native layer are injected; nothing
 * here depends on the machine running the tests.
 */
import { strict as assert } from "node:assert";
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import type { NetworkInterfaceInfo } from "node:os";
import {
	MAX_INTERFACES,
	MAX_INTERFACE_NAME_LENGTH,
	defaultBindingSettings,
	parseBindingSettings,
	type NetworkBindingSettings,
} from "../src/adapter/net/binding-settings.ts";
import { listCandidateInterfaces, resolveBinding, type InterfaceTable } from "../src/adapter/net/resolve.ts";
import { BindingUnavailableError, makeBoundSocket, setBindingSettingsProvider, setMechanismFailurePolicy } from "../src/adapter/net/index.ts";
import { getBindStatus, resetBindStatus } from "../src/adapter/net/status.ts";
import { setAdapterLogger } from "../src/adapter/logging.ts";

function v4(address: string, netmask = "255.255.255.0", internal = false): NetworkInterfaceInfo {
	return { address, netmask, family: "IPv4", mac: "00:00:00:00:00:00", internal, cidr: `${address}/24` };
}
const v6: NetworkInterfaceInfo = {
	address: "fe80::1",
	netmask: "ffff:ffff:ffff:ffff::",
	family: "IPv6",
	mac: "00:00:00:00:00:00",
	internal: false,
	cidr: "fe80::1/64",
	scopeid: 1,
};

const TABLE: InterfaceTable = {
	lo0: [v4("127.0.0.1", "255.0.0.0", true)],
	en0: [v6, v4("10.2.0.106")],
	utun9: [v4("10.8.0.2", "255.0.0.0")],
	wlan1: [v6], // IPv6 only: not available
	eth9: [],
};

function settings(over: Partial<NetworkBindingSettings>): NetworkBindingSettings {
	return { ...defaultBindingSettings(), ...over };
}

describe("parseBindingSettings", () => {
	it("defaults to system for anything that is not an object", () => {
		for (const v of [undefined, null, 5, "pinned", [], true]) {
			assert.deepEqual(parseBindingSettings(v), defaultBindingSettings());
		}
	});

	it("accepts valid pinned and priority values", () => {
		assert.deepEqual(parseBindingSettings({ mode: "pinned", interfaces: ["en0"] }), {
			mode: "pinned",
			interfaces: ["en0"],
			onNoneAvailable: "system",
		});
		assert.deepEqual(
			parseBindingSettings({ mode: "priority", interfaces: ["Ethernet 2", "Wi-Fi", "Ethernet 2"], onNoneAvailable: "error" }),
			{ mode: "priority", interfaces: ["Ethernet 2", "Wi-Fi"], onNoneAvailable: "error" },
		);
	});

	it("treats every invalid shape as system", () => {
		const bad: unknown[] = [
			{ mode: "auto", interfaces: ["en0"] },
			{ mode: "pinned" },
			{ mode: "pinned", interfaces: [] },
			{ mode: "pinned", interfaces: ["en0", "en1"] },
			{ mode: "priority", interfaces: [] },
			{ mode: "priority", interfaces: "en0" },
			{ mode: "priority", interfaces: ["en0", 3] },
			{ mode: "priority", interfaces: ["en0"], onNoneAvailable: "maybe" },
			{ mode: "priority", interfaces: ["../etc"] },
			{ mode: "priority", interfaces: ["en0\0"] },
			{ mode: "priority", interfaces: [" en0"] },
			{ mode: "priority", interfaces: ["en0\n"] },
			{ mode: "priority", interfaces: [""] },
		];
		for (const v of bad) assert.deepEqual(parseBindingSettings(v), defaultBindingSettings(), JSON.stringify(v));
	});

	it("enforces the list and name caps at the boundary", () => {
		const names = (n: number) => Array.from({ length: n }, (_, i) => `if${i}`);
		assert.equal(parseBindingSettings({ mode: "priority", interfaces: names(MAX_INTERFACES) }).mode, "priority");
		assert.equal(parseBindingSettings({ mode: "priority", interfaces: names(MAX_INTERFACES + 1) }).mode, "system");
		assert.equal(parseBindingSettings({ mode: "pinned", interfaces: ["a".repeat(MAX_INTERFACE_NAME_LENGTH)] }).mode, "pinned");
		assert.equal(parseBindingSettings({ mode: "pinned", interfaces: ["a".repeat(MAX_INTERFACE_NAME_LENGTH + 1)] }).mode, "system");
	});

	it("keeps a valid crash flag even when the rest is invalid, and caps its text", () => {
		const flag = { at: "2026-11-27T10:00:00Z", reason: "x".repeat(10_000) };
		const parsed = parseBindingSettings({ mode: "bogus", nativeDisabled: flag });
		assert.equal(parsed.mode, "system");
		assert.equal(parsed.nativeDisabled?.at, flag.at);
		assert.equal(parsed.nativeDisabled?.reason.length, 256);
		assert.equal(parseBindingSettings({ mode: "system", nativeDisabled: { at: 1, reason: "x" } }).nativeDisabled, undefined);
	});
});

describe("resolveBinding", () => {
	it("system never looks at the table", () => {
		assert.deepEqual(resolveBinding(settings({}), {} as InterfaceTable, "linux"), { kind: "system" });
	});

	it("pinned binds an available interface; mechanism follows the platform", () => {
		const s = settings({ mode: "pinned", interfaces: ["en0"] });
		assert.deepEqual(resolveBinding(s, TABLE, "darwin"), { kind: "bound", name: "en0", address: "10.2.0.106", mechanism: "local-address" });
		assert.deepEqual(resolveBinding(s, TABLE, "win32"), { kind: "bound", name: "en0", address: "10.2.0.106", mechanism: "local-address" });
		assert.deepEqual(resolveBinding(s, TABLE, "linux"), { kind: "bound", name: "en0", address: "10.2.0.106", mechanism: "native-device" });
	});

	it("pinned fails for a missing, internal, IPv6-only or address-less interface, whatever onNoneAvailable says", () => {
		for (const name of ["en9", "lo0", "wlan1", "eth9"]) {
			for (const none of ["system", "error"] as const) {
				const r = resolveBinding(settings({ mode: "pinned", interfaces: [name], onNoneAvailable: none }), TABLE, "darwin");
				assert.equal(r.kind, "unavailable", `${name}/${none}`);
			}
		}
	});

	it("priority takes the first available entry, in the user's order", () => {
		const r = resolveBinding(settings({ mode: "priority", interfaces: ["en9", "utun9", "en0"] }), TABLE, "darwin");
		assert.deepEqual(r, { kind: "bound", name: "utun9", address: "10.8.0.2", mechanism: "local-address" });
	});

	it("priority with none available: fallback or unavailable by onNoneAvailable", () => {
		const base = { mode: "priority" as const, interfaces: ["en9", "lo0"] };
		assert.equal(resolveBinding(settings({ ...base, onNoneAvailable: "system" }), TABLE, "darwin").kind, "fallback");
		assert.equal(resolveBinding(settings({ ...base, onNoneAvailable: "error" }), TABLE, "darwin").kind, "unavailable");
	});

	it("accepts the numeric IPv4 family older Node versions reported", () => {
		const old = { ...v4("10.2.0.5"), family: 4 } as unknown as NetworkInterfaceInfo;
		const r = resolveBinding(settings({ mode: "pinned", interfaces: ["en0"] }), { en0: [old] }, "darwin");
		assert.equal(r.kind, "bound");
	});
});

describe("listCandidateInterfaces", () => {
	it("lists only non-internal IPv4 interfaces", () => {
		assert.deepEqual(listCandidateInterfaces(TABLE).map((c) => c.name), ["en0", "utun9"]);
		assert.ok(listCandidateInterfaces(TABLE).every((c) => !c.suggested));
	});

	it("puts the interface whose subnet contains the target first and marks it", () => {
		const list = listCandidateInterfaces(TABLE, "10.2.0.32");
		assert.deepEqual(list.map((c) => [c.name, c.suggested]), [["en0", true], ["utun9", false]]);
	});

	it("prefers the longest prefix: a /24 LAN beats a /8 tunnel that also contains the target", () => {
		const table: InterfaceTable = { tun0: [v4("10.8.0.2", "255.0.0.0")], eth0: [v4("10.2.0.106")] };
		const list = listCandidateInterfaces(table, "10.2.0.32");
		assert.equal(list[0]!.name, "eth0");
		assert.equal(list[0]!.suggested, true);
		assert.equal(list.filter((c) => c.suggested).length, 1);
	});

	it("suggests nothing for a foreign or malformed target", () => {
		assert.ok(listCandidateInterfaces(TABLE, "192.168.5.5").every((c) => !c.suggested));
		assert.ok(listCandidateInterfaces(TABLE, "not-an-ip").every((c) => !c.suggested));
	});
});

describe("makeBoundSocket", () => {
	afterEach(() => {
		setBindingSettingsProvider(undefined);
		resetBindStatus();
	});
	const warnings: string[] = [];
	setAdapterLogger({ debug() {}, info() {}, error() {}, warn: (m) => void warnings.push(m) });

	function use(s: NetworkBindingSettings): void {
		setBindingSettingsProvider(() => s);
	}

	it("is system by default and never touches the interface table or native code", () => {
		const trap = new Proxy({}, { get() { throw new Error("table read"); }, ownKeys() { throw new Error("table read"); } }) as InterfaceTable;
		const r = makeBoundSocket("10.2.0.32", {
			interfaces: trap,
			platform: "linux",
			createNative: () => { throw new Error("native called"); },
		});
		assert.deepEqual(r, { kind: "system" });
		assert.deepEqual(getBindStatus(), { mode: "system", native: "not-needed" });
	});

	it("local-address: returns the address for connect() and no socket", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		const r = makeBoundSocket("10.2.0.32", { interfaces: TABLE, platform: "darwin" });
		assert.deepEqual(r, { kind: "bound", name: "en0", mechanism: "local-address", address: "10.2.0.106", localAddress: "10.2.0.106" });
		assert.deepEqual(getBindStatus().active, { name: "en0", address: "10.2.0.106", mechanism: "local-address" });
		assert.equal(getBindStatus().native, "not-needed");
	});

	it("pinned with a missing interface fails loudly", () => {
		use(settings({ mode: "pinned", interfaces: ["en9"] }));
		const r = makeBoundSocket("10.2.0.32", { interfaces: TABLE, platform: "darwin" });
		assert.equal(r.kind, "failed");
		assert.match((r as { error: Error }).error.message, /en9/);
	});

	it("priority + onNoneAvailable system falls back with a warning; error fails", () => {
		use(settings({ mode: "priority", interfaces: ["en9"], onNoneAvailable: "system" }));
		assert.deepEqual(makeBoundSocket("h", { interfaces: TABLE, platform: "darwin" }), { kind: "system" });
		assert.match(getBindStatus().lastWarning ?? "", /en9.*system routing/);
		use(settings({ mode: "priority", interfaces: ["en9"], onNoneAvailable: "error" }));
		assert.equal(makeBoundSocket("h", { interfaces: TABLE, platform: "darwin" }).kind, "failed");
	});

	it("logs a repeated warning once, not per connection", () => {
		warnings.length = 0;
		use(settings({ mode: "priority", interfaces: ["en9"], onNoneAvailable: "system" }));
		for (let i = 0; i < 5; i++) makeBoundSocket("h", { interfaces: TABLE, platform: "darwin" });
		assert.equal(warnings.length, 1);
	});

	const LINUX = { interfaces: TABLE, platform: "linux" } as const;
	const fakeSocket = (fd: number) => ({ fd }) as never;

	it("native-device: wraps the fd the native layer returned", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		const r = makeBoundSocket("h", { ...LINUX, createNative: () => ({ ok: true, fd: 42 }), socketFromFd: fakeSocket });
		assert.equal(r.kind, "bound");
		assert.deepEqual((r as { socket: unknown }).socket, { fd: 42 });
		assert.equal(getBindStatus().native, "ok");
	});

	it("mechanism failure uses system routing for pinned too, with warning and status", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		const r = makeBoundSocket("h", { ...LINUX, createNative: () => ({ ok: false, kind: "mechanism-failed", detail: "koffi missing" }) });
		assert.deepEqual(r, { kind: "system" });
		assert.equal(getBindStatus().native, "unavailable");
		assert.match(getBindStatus().lastWarning ?? "", /koffi missing/);
	});

	it("closes the fd when the socket cannot be adopted (no descriptor leak)", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		const fd = openSync(new URL(import.meta.url), "r");
		try {
			const r = makeBoundSocket("h", { ...LINUX, createNative: () => ({ ok: true, fd }), socketFromFd: () => { throw new Error("bad fd"); } });
			assert.deepEqual(r, { kind: "system" });
			assert.throws(() => fstatSync(fd), /EBADF/, "the fd is still open");
		} finally {
			try { closeSync(fd); } catch { /* closed by the code under test */ }
		}
	});

	it("the strict policy (scripts) turns a mechanism failure into a failed connect, not system routing", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		setMechanismFailurePolicy("error");
		try {
			const r = makeBoundSocket("h", { ...LINUX, createNative: () => ({ ok: false, kind: "mechanism-failed", detail: "no marker directory set" }) });
			assert.equal(r.kind, "failed");
			assert.ok(r.kind === "failed" && r.error instanceof BindingUnavailableError);
			assert.match(r.kind === "failed" ? r.error.message : "", /no marker directory set/);
		} finally {
			setMechanismFailurePolicy("system");
		}
	});

	it("a missing interface is a BindingUnavailableError, so callers can tell it from a blocked network", () => {
		use(settings({ mode: "pinned", interfaces: ["en9"] }));
		const r = makeBoundSocket("h", { interfaces: TABLE, platform: "darwin" });
		assert.ok(r.kind === "failed" && r.error instanceof BindingUnavailableError);
	});

	it("a successful bind supersedes the warning of the outage that is over", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		assert.equal(makeBoundSocket("h", { interfaces: { lo0: TABLE.lo0! }, platform: "darwin" }).kind, "failed");
		assert.match(getBindStatus().lastWarning ?? "", /not available/);
		assert.equal(makeBoundSocket("h", { interfaces: TABLE, platform: "darwin" }).kind, "bound");
		assert.equal(getBindStatus().lastWarning, undefined);
		assert.equal(getBindStatus().active?.name, "en0");
	});

	it("no-such-device follows the mode rules: pinned and error fail, priority+system falls back", () => {
		const gone = () => ({ ok: false, kind: "no-such-device", detail: "gone" }) as const;
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		assert.equal(makeBoundSocket("h", { ...LINUX, createNative: gone }).kind, "failed");
		use(settings({ mode: "priority", interfaces: ["en0"], onNoneAvailable: "error" }));
		assert.equal(makeBoundSocket("h", { ...LINUX, createNative: gone }).kind, "failed");
		use(settings({ mode: "priority", interfaces: ["en0"], onNoneAvailable: "system" }));
		assert.deepEqual(makeBoundSocket("h", { ...LINUX, createNative: gone }), { kind: "system" });
	});

	// Source of the expected values: the user's rule of 2026-11-27 "wenn nur priorisiert,
	// nimm das beste verfügbare" plus `onNoneAvailable` deciding when none is left.
	// Coverage contribution: the ENODEV branch of the priority loop in makeBoundSocket.
	it("priority: an interface the kernel refuses (ENODEV) is skipped and the next listed one is tried", () => {
		const table: InterfaceTable = { eth0: [v4("10.2.0.5")], wlan0: [v4("10.2.0.6")] };
		const tried: string[] = [];
		const createNative = (name: string) => {
			tried.push(name);
			return name === "eth0" ? ({ ok: false, kind: "no-such-device", detail: "gone" } as const) : ({ ok: true, fd: 99 } as const);
		};
		use(settings({ mode: "priority", interfaces: ["eth0", "wlan0"], onNoneAvailable: "error" }));
		const r = makeBoundSocket("h", { interfaces: table, platform: "linux", createNative, socketFromFd: () => ({}) as never, readRpFilter: () => 0 });
		assert.deepEqual(tried, ["eth0", "wlan0"]);
		assert.equal(r.kind === "bound" && r.name, "wlan0");
	});

	it("priority: when every listed interface is refused, onNoneAvailable decides", () => {
		const table: InterfaceTable = { eth0: [v4("10.2.0.5")], wlan0: [v4("10.2.0.6")] };
		const gone = () => ({ ok: false, kind: "no-such-device", detail: "gone" }) as const;
		const opts = { interfaces: table, platform: "linux", createNative: gone, readRpFilter: () => 0 };
		use(settings({ mode: "priority", interfaces: ["eth0", "wlan0"], onNoneAvailable: "error" }));
		assert.equal(makeBoundSocket("h", opts).kind, "failed");
		use(settings({ mode: "priority", interfaces: ["eth0", "wlan0"], onNoneAvailable: "system" }));
		assert.deepEqual(makeBoundSocket("h", opts), { kind: "system" });
	});

	it("pinned: ENODEV never moves on to another interface", () => {
		const table: InterfaceTable = { eth0: [v4("10.2.0.5")], wlan0: [v4("10.2.0.6")] };
		const tried: string[] = [];
		use(settings({ mode: "pinned", interfaces: ["eth0"] }));
		const r = makeBoundSocket("h", {
			interfaces: table,
			platform: "linux",
			createNative: (n) => (tried.push(n), { ok: false, kind: "no-such-device", detail: "gone" } as const),
		});
		assert.equal(r.kind, "failed");
		assert.deepEqual(tried, ["eth0"]);
	});

	// Source: docs/interface-binding-spike-2026-11.md (strict rp_filter drops the SYN-ACK).
	it("a bound Linux socket under strict rp_filter reports a warning but still binds", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		const r = makeBoundSocket("h", { ...LINUX, createNative: () => ({ ok: true, fd: 99 }), socketFromFd: () => ({}) as never, readRpFilter: () => 1 });
		assert.equal(r.kind, "bound");
		assert.match(getBindStatus().lastWarning ?? "", /rp_filter/);
		assert.equal(getBindStatus().native, "ok");
	});

	it("loose rp_filter leaves the status without a warning", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		makeBoundSocket("h", { ...LINUX, createNative: () => ({ ok: true, fd: 99 }), socketFromFd: () => ({}) as never, readRpFilter: () => 2 });
		assert.equal(getBindStatus().lastWarning, undefined);
	});

	it("nativeDisabled: system routing, native never called, status disabled", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"], nativeDisabled: { at: "t", reason: "crashed in setsockopt()" } }));
		const r = makeBoundSocket("h", { ...LINUX, createNative: () => { throw new Error("native called"); } });
		assert.deepEqual(r, { kind: "system" });
		assert.equal(getBindStatus().native, "disabled");
		assert.match(getBindStatus().lastWarning ?? "", /crashed in setsockopt/);
	});

	it("nativeDisabled does not affect the local-address mechanism", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"], nativeDisabled: { at: "t", reason: "r" } }));
		assert.equal(makeBoundSocket("h", { interfaces: TABLE, platform: "darwin" }).kind, "bound");
	});

	it("never throws: a throwing native layer, socket adoption or provider becomes system routing", () => {
		use(settings({ mode: "pinned", interfaces: ["en0"] }));
		assert.deepEqual(makeBoundSocket("h", { ...LINUX, createNative: () => { throw new Error("boom"); } }), { kind: "system" });
		// A real descriptor of our own: the code under test closes it, and fd 1 would be stdout.
		const fd = openSync(new URL(import.meta.url), "r");
		try {
			assert.deepEqual(
				makeBoundSocket("h", { ...LINUX, createNative: () => ({ ok: true, fd }), socketFromFd: () => { throw new Error("bad fd"); } }),
				{ kind: "system" },
			);
		} finally {
			try { closeSync(fd); } catch { /* closed by the code under test */ }
		}
		setBindingSettingsProvider(() => { throw new Error("provider"); });
		assert.deepEqual(makeBoundSocket("h"), { kind: "system" });
	});
});

describe("koffi isolation", () => {
	function files(dir: string): string[] {
		return readdirSync(dir).flatMap((n) => {
			const p = join(dir, n);
			return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
		});
	}
	it("no file under src/ imports koffi statically; only native-linux.ts (and the plugin entry, for the shipped path) names it at all", () => {
		const srcDir = new URL("../src", import.meta.url).pathname;
		const all = files(srcDir);
		assert.ok(all.length > 20, `scan saw only ${all.length} files`);
		const staticImport = /(?:^|\n)\s*(?:import|export)\b[^\n;]*['"]koffi['"]|require\(\s*['"]koffi['"]\s*\)|import\(\s*['"]koffi['"]\s*\)/;
		for (const f of all) {
			const text = readFileSync(f, "utf8");
			assert.ok(!staticImport.test(text), `${f} imports koffi directly`);
			if (/koffi/i.test(text) && !f.endsWith("native-linux.ts") && !f.endsWith("/net/index.ts") && !f.endsWith("/net/status.ts") && !f.endsWith("/src/plugin.ts")) {
				assert.fail(`${f} mentions koffi`);
			}
		}
	});
});
