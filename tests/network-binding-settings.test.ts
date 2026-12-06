/**
 * Persistence, crash recovery and the Property Inspector protocol of the network
 * interface binding (src/actions/network-binding.ts), plus the connection drop a
 * changed setting triggers. SDK-free: every dependency is injected.
 *
 * The write gate in eiscp-base opens once per process, so this file opens it once
 * in `before` and nothing here tests the "refuses before the load" case (that one
 * lives in global-settings.test.ts).
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { before, beforeEach, describe, it } from "node:test";
import {
	markGlobalSettingsLoaded,
	setCachedGlobalSettings,
	setGlobalSettingsWriter,
	type GlobalSettings,
} from "../src/actions/eiscp-base.ts";
import {
	handleNetworkBindingPayload,
	networkBindingSettings,
	notifyBindingSettingsLoaded,
	reportSettingsLoadFailure,
	persistNativeDisabled,
	markNativeDisabledInMemory,
	reenableNativeBinding,
	recoverFromNativeCrash,
	setNetworkBinding,
	setNetworkBindingChangeHandler,
	type CrashRecoveryDeps,
	type NetworkBindingDeps,
} from "../src/actions/network-binding.ts";
import { ConnectionManager } from "../src/adapter/eiscp/connection-manager.ts";
import { defaultBindingSettings, type NetworkBindingSettings } from "../src/adapter/net/binding-settings.ts";
import type { InterfaceTable } from "../src/adapter/net/resolve.ts";
import { getBindStatus, resetBindStatus, type BindStatus } from "../src/adapter/net/status.ts";

const persisted: GlobalSettings[] = [];

before(() => {
	setGlobalSettingsWriter(async (gs) => {
		persisted.push(structuredClone(gs));
	});
	setCachedGlobalSettings({});
	markGlobalSettingsLoaded();
});

beforeEach(() => {
	persisted.length = 0;
	setCachedGlobalSettings({ names: { h: { SLI: { "01": "TV" } } } });
	setNetworkBindingChangeHandler(undefined);
});

const pinned = (name: string): NetworkBindingSettings => ({ mode: "pinned", interfaces: [name], onNoneAvailable: "system" });

describe("setNetworkBinding / networkBindingSettings", () => {
	it("stores through the funnel and keeps every other setting", async () => {
		await setNetworkBinding(pinned("en0"));
		assert.equal(persisted.length, 1);
		assert.deepEqual(persisted[0]!.names, { h: { SLI: { "01": "TV" } } }, "the learned names must survive");
		assert.deepEqual(networkBindingSettings(persisted[0]!), pinned("en0"));
	});

	it("reads a corrupt stored value as system", () => {
		for (const bad of ["pinned", 7, null, { mode: "pinned" }, { mode: "pinned", interfaces: ["a", "b"] }, { mode: "zzz" }]) {
			assert.equal(networkBindingSettings({ networkBinding: bad as never }).mode, "system", JSON.stringify(bad));
		}
	});

	it("an unchanged value writes nothing and does not drop connections", async () => {
		let drops = 0;
		setNetworkBindingChangeHandler(() => drops++);
		await setNetworkBinding(pinned("en0"));
		await setNetworkBinding(pinned("en0"));
		assert.equal(persisted.length, 1);
		assert.equal(drops, 1);
	});

	it("carries the crash flag over: the PI cannot clear it by saving", async () => {
		const flag = { at: "2026-11-27T10:00:00.000Z", reason: "crashed" };
		markNativeDisabledInMemory(flag);
		await setNetworkBinding({ ...pinned("en0"), nativeDisabled: undefined });
		assert.deepEqual(networkBindingSettings(persisted.at(-1)!).nativeDisabled, flag);
	});

	it("a changed setting invokes the change handler", async () => {
		let drops = 0;
		setNetworkBindingChangeHandler(() => drops++);
		await setNetworkBinding(pinned("en0"));
		await setNetworkBinding({ mode: "priority", interfaces: ["en0", "en1"], onNoneAvailable: "error" });
		assert.equal(drops, 2);
	});

	it("a throwing change handler does not fail the save", async () => {
		setNetworkBindingChangeHandler(() => {
			throw new Error("boom");
		});
		await setNetworkBinding(pinned("en0"));
		assert.equal(networkBindingSettings(persisted.at(-1)!).mode, "pinned");
	});
});

describe("reenableNativeBinding", () => {
	it("clears the flag, keeps the choice and drops connections", async () => {
		await setNetworkBinding(pinned("en0"));
		await persistNativeDisabled({ at: "2026-11-27T10:00:00.000Z", reason: "crashed" });
		let drops = 0;
		setNetworkBindingChangeHandler(() => drops++);
		assert.equal(await reenableNativeBinding(), true);
		const stored = networkBindingSettings(persisted.at(-1)!);
		assert.equal(stored.nativeDisabled, undefined);
		assert.deepEqual(stored, pinned("en0"));
		assert.equal(drops, 1);
	});

	it("without a flag it writes nothing", async () => {
		persisted.length = 0;
		assert.equal(await reenableNativeBinding(), false);
		assert.equal(persisted.length, 0);
	});
});

describe("recoverFromNativeCrash", () => {
	function harness(opts: { marker: boolean; loaded: boolean; persistFails?: boolean }) {
		const events: string[] = [];
		const warnings: string[] = [];
		const deps: CrashRecoveryDeps = {
			settingsLoaded: opts.loaded,
			readMarker: () => (opts.marker ? { pid: 1, time: "2026-11-27T09:00:00.000Z", label: "setsockopt" } : undefined),
			clearMarker: () => events.push("clear"),
			applyInMemory: () => events.push("memory"),
			persist: async () => {
				events.push("persist");
				if (opts.persistFails) throw new Error("disk full");
			},
			now: () => new Date("2026-11-27T10:00:00.000Z"),
			log: { warn: (m) => warnings.push(m) },
		};
		return { deps, events, warnings };
	}

	it("marker present and settings loaded: flag in memory, persisted, THEN marker cleared", async () => {
		const h = harness({ marker: true, loaded: true });
		assert.equal(await recoverFromNativeCrash(h.deps), "flagged");
		assert.deepEqual(h.events, ["memory", "persist", "clear"]);
		assert.match(h.warnings.join("\n"), /disabled/);
	});

	it("marker present but settings not loaded: marker kept, nothing written", async () => {
		const h = harness({ marker: true, loaded: false });
		assert.equal(await recoverFromNativeCrash(h.deps), "kept");
		assert.deepEqual(h.events, []);
		assert.equal(h.warnings.length, 1);
	});

	it("no marker: nothing happens", async () => {
		const h = harness({ marker: false, loaded: true });
		assert.equal(await recoverFromNativeCrash(h.deps), "none");
		assert.deepEqual(h.events, []);
	});

	it("a failing persist keeps the marker and does not throw", async () => {
		const h = harness({ marker: true, loaded: true, persistFails: true });
		assert.equal(await recoverFromNativeCrash(h.deps), "kept");
		assert.deepEqual(h.events, ["memory", "persist"]);
	});

	it("a throwing marker read does not throw", async () => {
		const h = harness({ marker: true, loaded: true });
		h.deps.readMarker = () => {
			throw new Error("EIO");
		};
		assert.equal(await recoverFromNativeCrash(h.deps), "kept");
	});

	it("the real persistence functions store the flag the parser reads back", async () => {
		const disabled = { at: "2026-11-27T10:00:00.000Z", reason: "crashed during setsockopt" };
		markNativeDisabledInMemory(disabled);
		await persistNativeDisabled(disabled);
		assert.deepEqual(networkBindingSettings(persisted.at(-1)!).nativeDisabled, disabled);
		assert.equal(networkBindingSettings(persisted.at(-1)!).mode, "system");
	});
});

describe("handleNetworkBindingPayload", () => {
	const table: InterfaceTable = {
		lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "", internal: true, cidr: "127.0.0.1/8" }],
		en0: [{ address: "10.2.0.5", netmask: "255.255.255.0", family: "IPv4", mac: "", internal: false, cidr: "10.2.0.5/24" }],
		utun3: [{ address: "10.0.0.2", netmask: "255.0.0.0", family: "IPv4", mac: "", internal: false, cidr: "10.0.0.2/8" }],
	};
	const status: BindStatus = { mode: "system", native: "not-needed" };

	function deps(over: Partial<NetworkBindingDeps> = {}): { d: NetworkBindingDeps; writes: NetworkBindingSettings[]; reenables: number[] } {
		let stored = defaultBindingSettings();
		const writes: NetworkBindingSettings[] = [];
		const reenables: number[] = [];
		const d: NetworkBindingDeps = {
			read: () => stored,
			write: async (n) => {
				writes.push(n);
				stored = n;
				return true;
			},
			reenable: async () => {
				reenables.push(1);
				return true;
			},
			interfaces: () => table,
			status: () => status,
			platform: () => "darwin",
			host: () => "10.2.0.32",
			...over,
		};
		return { d, writes, reenables };
	}

	it("get: stored value, candidates (no loopback), suggestion for the receiver, status", async () => {
		const { d } = deps();
		const r = await handleNetworkBindingPayload({ event: "getNetworkBinding" }, d);
		assert.ok(r);
		assert.deepEqual(
			r.candidates.map((c) => c.name),
			["en0", "utun3"],
			"the interface on the receiver's /24 comes first, loopback is absent",
		);
		assert.equal(r.suggested, "en0");
		assert.deepEqual(r.settings, { mode: "system", interfaces: [], onNoneAvailable: "system" });
		assert.deepEqual(r.status, status);
		assert.equal(r.mechanism, "local-address");
	});

	it("get without a known receiver suggests nothing", async () => {
		const { d } = deps({ host: () => undefined });
		const r = await handleNetworkBindingPayload({ event: "getNetworkBinding" }, d);
		assert.equal(r?.suggested, undefined);
	});

	it("messages that are not ours are left alone", async () => {
		const { d } = deps();
		for (const p of [null, "x", 3, {}, { event: "getDevices" }, { event: "setWakeOnPress", value: true }]) {
			assert.equal(await handleNetworkBindingPayload(p, d), undefined, JSON.stringify(p));
		}
	});

	it("set: a valid payload is stored and answered as stored", async () => {
		const { d, writes } = deps();
		const r = await handleNetworkBindingPayload(
			{ event: "setNetworkBinding", value: { mode: "priority", interfaces: ["en0", "en0", "utun3"], onNoneAvailable: "error" } },
			d,
		);
		assert.equal(writes.length, 1);
		assert.deepEqual(writes[0]!.interfaces, ["en0", "utun3"], "duplicates are removed by the parser");
		assert.deepEqual(r?.settings, { mode: "priority", interfaces: ["en0", "utun3"], onNoneAvailable: "error" });
		assert.equal(r?.error, undefined);
	});

	it("set: invalid payloads are rejected without writing", async () => {
		const invalid: unknown[] = [
			undefined,
			null,
			"pinned",
			[],
			{ mode: "bogus", interfaces: ["en0"] },
			{ mode: "pinned", interfaces: [] },
			{ mode: "pinned", interfaces: ["en0", "en1"] },
			{ mode: "pinned", interfaces: ["../etc"] },
			{ mode: "priority", interfaces: "en0" },
			{ mode: "priority", interfaces: ["en0"], onNoneAvailable: "maybe" },
			{ mode: "priority", interfaces: Array.from({ length: 40 }, (_, i) => `en${i}`) },
		];
		for (const value of invalid) {
			const { d, writes } = deps();
			const r = await handleNetworkBindingPayload({ event: "setNetworkBinding", value }, d);
			assert.equal(writes.length, 0, `must not store ${JSON.stringify(value)}`);
			assert.match(r?.error ?? "", /nothing was saved/, JSON.stringify(value));
			assert.equal(r?.settings && (r.settings as { mode: string }).mode, "system", "answers with what is stored");
		}
	});

	it("set: the PI cannot smuggle in the crash flag", async () => {
		const { d, writes } = deps();
		await handleNetworkBindingPayload(
			{ event: "setNetworkBinding", value: { mode: "pinned", interfaces: ["en0"], nativeDisabled: { at: "x", reason: "y" } } },
			d,
		);
		assert.equal(writes[0]!.nativeDisabled, undefined);
	});

	it("set: mode system is valid and stores no interfaces", async () => {
		const { d, writes } = deps();
		await handleNetworkBindingPayload({ event: "setNetworkBinding", value: { mode: "system", interfaces: ["en0"] } }, d);
		assert.deepEqual(writes[0], defaultBindingSettings());
	});

	it("set: a failing write is answered with an error, not thrown", async () => {
		const { d } = deps({
			write: async () => {
				throw new Error("disk full");
			},
		});
		const r = await handleNetworkBindingPayload({ event: "setNetworkBinding", value: pinned("en0") }, d);
		assert.match(r?.error ?? "", /could not be saved/);
	});

	it("reenable: calls the clearing function and answers", async () => {
		const { d, reenables } = deps();
		const r = await handleNetworkBindingPayload({ event: "reenableNativeBinding" }, d);
		assert.equal(reenables.length, 1);
		assert.ok(r);
	});

	it("get never calls write or reenable", async () => {
		const { d, writes, reenables } = deps();
		await handleNetworkBindingPayload({ event: "getNetworkBinding", value: pinned("en0") }, d);
		assert.equal(writes.length + reenables.length, 0);
	});
});

describe("ConnectionManager.reconnectAll", () => {
	async function countingServer() {
		const server = createServer();
		let opened = 0;
		let closed = 0;
		const sockets: Socket[] = [];
		server.on("connection", (socket: Socket) => {
			opened++;
			sockets.push(socket);
			socket.on("error", () => {});
			socket.on("close", () => closed++);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		// `server.close()` waits for open connections, so a failing test would hang the run.
		const stop = () => {
			server.close();
			for (const sock of sockets) sock.destroy();
		};
		return { server, port: (server.address() as AddressInfo).port, opened: () => opened, closed: () => closed, stop };
	}
	const until = async (p: () => boolean, ms = 3000) => {
		const t = Date.now();
		while (!p() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 10));
		assert.ok(p(), "condition not reached in time");
	};

	it("a changed binding drops the live connection and connects again", async () => {
		const s = await countingServer();
		const mgr = new ConnectionManager();
		const events: string[] = [];
		mgr.addConnectionObserver((_h, e) => events.push(e));
		setNetworkBindingChangeHandler(() => {
			mgr.reconnectAll();
		});
		try {
			await mgr.ensureConnected("127.0.0.1", s.port);
			await until(() => s.opened() === 1);
			await setNetworkBinding(pinned("en0"));
			await until(() => s.opened() === 2);
			assert.equal(s.closed() >= 1, true, "the old socket was closed");
			// Recovery: the last word is "connected", so nothing stays Offline.
			await until(() => events.at(-1) === "connected");
			assert.deepEqual(events.slice(0, 3), ["connected", "disconnected", "connected"]);
		} finally {
			setNetworkBindingChangeHandler(undefined);
			(await mgr.ensureConnected("127.0.0.1", s.port)).disconnect();
			s.stop();
		}
	});

	it("hosts that are not connected are left alone and nothing is returned", () => {
		const mgr = new ConnectionManager();
		assert.deepEqual(mgr.reconnectAll(), []);
	});

	it("a receiver that is gone after the change reports connect-failed (backoff takes over)", async () => {
		const s = await countingServer();
		const mgr = new ConnectionManager();
		const events: string[] = [];
		mgr.addConnectionObserver((_h, e) => events.push(e));
		await mgr.ensureConnected("127.0.0.1", s.port);
		// Stop listening (the open connection stays); the reconnect then meets a closed port.
		s.server.close();
		try {
			assert.deepEqual(mgr.reconnectAll(), ["127.0.0.1"]);
			await until(() => events.includes("connect-failed"));
		} finally {
			s.stop();
		}
	});
});

describe("module hygiene", () => {
	it("network-binding.ts does not import the Stream Deck SDK", () => {
		const src = readFileSync(new URL("../src/actions/network-binding.ts", import.meta.url), "utf8");
		assert.equal(/from\s+["']@elgato\/streamdeck["']/.test(src), false);
	});
});

describe("settings that arrive after the first connections", () => {
	it("drops the live connections when the loaded settings ask for a binding, and only then", () => {
		let calls = 0;
		setNetworkBindingChangeHandler(() => calls++);
		assert.equal(notifyBindingSettingsLoaded({}), false);
		assert.equal(notifyBindingSettingsLoaded({ networkBinding: { mode: "system" } }), false);
		assert.equal(calls, 0, "system mode: nothing to re-bind, nothing may be reconnected");
		assert.equal(notifyBindingSettingsLoaded({ networkBinding: { mode: "pinned", interfaces: ["en0"] } }), true);
		assert.equal(notifyBindingSettingsLoaded({ networkBinding: { mode: "priority", interfaces: ["en0"] } }), true);
		assert.equal(calls, 2);
	});

	it("the plugin entry point calls it after the settings load (the one wiring no test can run)", () => {
		const plugin = readFileSync(new URL("../src/plugin.ts", import.meta.url), "utf8");
		const load = plugin.slice(plugin.indexOf("getGlobalSettings<GlobalSettings>()"));
		assert.match(load, /markGlobalSettingsLoaded\(\)[\s\S]*notifyBindingSettingsLoaded\(gs\)/);
	});
});

// Source: the user's decision of 2026-12-06 ("versuche immer eine Verbindung herzustellen,
// warne wenn's nicht geht"). Coverage contribution: reportSettingsLoadFailure.
describe("reportSettingsLoadFailure", () => {
	it("leaves connections on system routing and surfaces a warning in the status", () => {
		resetBindStatus();
		reportSettingsLoadFailure();
		const st = getBindStatus();
		assert.equal(st.mode, "system");
		assert.match(st.lastWarning ?? "", /settings could not be loaded/);
		resetBindStatus();
	});
});
