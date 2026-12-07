/**
 * The interface binding at every socket site: control connection, port probe,
 * cover over HTTP and UDP discovery.
 *
 * No second interface is needed. The injected interface table presents
 * 127.0.0.1 as a non-internal interface, and the mock receiver listens there.
 * The negative cases bind to 192.0.2.1 (TEST-NET-1, assigned to no machine): the
 * kernel refuses a `localAddress` it does not own, so a refusal proves the
 * address reached the socket. A success would not prove anything, because
 * loopback traffic carries 127.0.0.1 either way.
 */
import { strict as assert } from "node:assert";
import net from "node:net";
import { after, afterEach, describe, it } from "node:test";
import type { NetworkInterfaceInfo } from "node:os";
import { fetchCoverOverHttp } from "../src/adapter/eiscp/art-http.ts";
import { discoverEiscpDevicesStreaming, type EiscpDiscoveryError } from "../src/adapter/eiscp/discover.ts";
import { checkPort } from "../src/adapter/eiscp/network-scanner.ts";
import { ConnectionState, EiscpTransport } from "../src/adapter/eiscp/transport.ts";
import { parseBindingSettings } from "../src/adapter/net/binding-settings.ts";
import { setBindingSettingsProvider } from "../src/adapter/net/index.ts";
import type { InterfaceTable } from "../src/adapter/net/resolve.ts";
import { startMockReceiver } from "./helpers/mock-receiver.ts";

function entry(address: string): NetworkInterfaceInfo {
	return { address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: null };
}

/** `lan0` is loopback in disguise; `ghost0` has an address the machine does not own. */
const TABLE: InterfaceTable = { lan0: [entry("127.0.0.1")], ghost0: [entry("192.0.2.1")] };
const binding = { interfaces: TABLE, platform: "darwin" };

function use(settings: unknown): void {
	setBindingSettingsProvider(() => parseBindingSettings(settings));
}

const jpeg = (n = 256) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n, 0x41), Buffer.from([0xff, 0xd9])]);
const hostOf = (url: string) => url.replace(/^https?:\/\//, "");

afterEach(() => setBindingSettingsProvider(undefined));
after(() => setBindingSettingsProvider(undefined));

describe("control connection", () => {
	it("binds to the chosen interface address and connects", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const mock = await startMockReceiver();
		const t = new EiscpTransport({ host: "127.0.0.1", port: mock.port, binding });
		try {
			await t.connect();
			await mock.waitForClient();
			assert.equal(t.getState(), ConnectionState.CONNECTED);
			const remotes = [...mock.sockets].map((s) => s.remoteAddress);
			assert.deepEqual(remotes, ["127.0.0.1"]);
		} finally {
			t.disconnect();
			await mock.close();
		}
	});

	it("hands the address to the socket: an address the machine does not own is refused", async () => {
		use({ mode: "pinned", interfaces: ["ghost0"] });
		const mock = await startMockReceiver();
		const t = new EiscpTransport({ host: "127.0.0.1", port: mock.port, binding, connectTimeout: 2000 });
		const errors: Error[] = [];
		t.on("error", (e) => errors.push(e));
		try {
			await assert.rejects(t.connect(), (e: NodeJS.ErrnoException) => e.code === "EADDRNOTAVAIL");
			assert.equal(t.getState(), ConnectionState.DISCONNECTED);
			assert.equal(errors.length, 1);
			assert.equal(mock.sockets.size, 0);
		} finally {
			await mock.close();
		}
	});

	it("pinned and missing: the connect fails with a clear error and never reaches the receiver", async () => {
		use({ mode: "pinned", interfaces: ["nope0"] });
		const mock = await startMockReceiver();
		const t = new EiscpTransport({ host: "127.0.0.1", port: mock.port, binding });
		const errors: Error[] = [];
		t.on("error", (e) => errors.push(e));
		try {
			await assert.rejects(t.connect(), /Network interface binding: pinned interface "nope0" is not available/);
			assert.equal(t.getState(), ConnectionState.DISCONNECTED);
			assert.equal(errors.length, 1, "the error event fires like for any connect failure");
			assert.equal(mock.sockets.size, 0, "no silent fallback to system routing");
			// And the transport is usable afterwards: a later connect is not stuck on the failed attempt.
			use({ mode: "system" });
			await t.connect();
			assert.equal(t.getState(), ConnectionState.CONNECTED);
		} finally {
			t.disconnect();
			await mock.close();
		}
	});

	it("priority with no interface available falls back to system routing", async () => {
		use({ mode: "priority", interfaces: ["nope0"], onNoneAvailable: "system" });
		const mock = await startMockReceiver();
		const t = new EiscpTransport({ host: "127.0.0.1", port: mock.port, binding });
		try {
			await t.connect();
			assert.equal(t.getState(), ConnectionState.CONNECTED);
		} finally {
			t.disconnect();
			await mock.close();
		}
	});

	it("priority with onNoneAvailable error fails", async () => {
		use({ mode: "priority", interfaces: ["nope0"], onNoneAvailable: "error" });
		const mock = await startMockReceiver();
		const t = new EiscpTransport({ host: "127.0.0.1", port: mock.port, binding });
		t.on("error", () => {});
		try {
			await assert.rejects(t.connect(), /Network interface binding/);
			assert.equal(mock.sockets.size, 0);
		} finally {
			await mock.close();
		}
	});

	it("system mode connects as before, whatever the table says", async () => {
		use({ mode: "system" });
		const mock = await startMockReceiver();
		const t = new EiscpTransport({ host: "127.0.0.1", port: mock.port, binding: { interfaces: {}, platform: "darwin" } });
		try {
			await t.connect();
			assert.equal(t.getState(), ConnectionState.CONNECTED);
		} finally {
			t.disconnect();
			await mock.close();
		}
	});
});

describe("port probe", () => {
	it("bound: open port is found; wrong source address and missing pinned interface answer false", async () => {
		const mock = await startMockReceiver();
		try {
			use({ mode: "pinned", interfaces: ["lan0"] });
			assert.equal(await checkPort("127.0.0.1", mock.port, 1000, binding), true);
			use({ mode: "pinned", interfaces: ["ghost0"] });
			assert.equal(await checkPort("127.0.0.1", mock.port, 1000, binding), false, "localAddress is used");
			use({ mode: "pinned", interfaces: ["nope0"] });
			assert.equal(await checkPort("127.0.0.1", mock.port, 1000, binding), false, "no fallback to the system route");
			use({ mode: "system" });
			assert.equal(await checkPort("127.0.0.1", mock.port, 1000, binding), true, "control: the port is open");
		} finally {
			await mock.close();
		}
	});
});

describe("cover over HTTP, interface bound", () => {
	it("fetches through node:http with the bound address", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const art = jpeg(1024);
		const mock = await startMockReceiver({ http: { art } });
		try {
			const image = await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding });
			assert.ok(image);
			assert.deepEqual(image.bytes, art);
		} finally {
			await mock.close();
		}
	});

	it("the bound request really leaves through the address (and uses only the announced path)", async () => {
		use({ mode: "pinned", interfaces: ["ghost0"] });
		const mock = await startMockReceiver({ http: { art: jpeg(128) } });
		try {
			assert.equal(await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding }), undefined);
			// Control: the same receiver answers when not bound.
			use({ mode: "system" });
			assert.ok(await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding }));
			// A foreign authority in the announcement is still ignored on the bound path.
			use({ mode: "pinned", interfaces: ["lan0"] });
			const image = await fetchCoverOverHttp(hostOf(mock.httpUrl!), "http://evil.invalid:1/album_art.cgi", { binding });
			assert.ok(image, "the request went to the connected receiver, not to the announced host");
		} finally {
			await mock.close();
		}
	});

	it("pinned and missing: no cover and no request over the system route", async () => {
		use({ mode: "pinned", interfaces: ["nope0"] });
		const mock = await startMockReceiver({ http: { art: jpeg(128) } });
		try {
			assert.equal(await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding }), undefined);
		} finally {
			await mock.close();
		}
	});

	it("survives a server that never finishes the body (streaming cap, bound path)", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const mock = await startMockReceiver({ http: { art: jpeg(4096), neverEnds: true } });
		try {
			const started = Date.now();
			const image = await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding, maxBytes: 64 * 1024 });
			assert.equal(image, undefined);
			assert.ok(Date.now() - started < 4_000, `took ${Date.now() - started} ms: did it wait for the timeout?`);
		} finally {
			await mock.close();
		}
	});

	it("refuses a chunked body that overruns the cap: only the byte count can stop it (bound path)", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		// No Content-Length is declared, and 2 x 8192 bytes of a valid JPEG would pass verify() if the cap did not abort.
		const mock = await startMockReceiver({ http: { art: jpeg(8192), chunked: true } });
		try {
			assert.equal(await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding, maxBytes: 1024 }), undefined);
			// Control: the same server answers with a cap that fits.
			assert.ok(await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding, maxBytes: 64 * 1024 }));
		} finally {
			await mock.close();
		}
	});

	async function untilClosed(mock: { httpOpenConnections(): number }): Promise<number> {
		const start = Date.now();
		while (mock.httpOpenConnections() > 0 && Date.now() - start < 2000) await new Promise((r) => setTimeout(r, 20));
		return mock.httpOpenConnections();
	}

	it("lets go of the socket when the declared length is over the cap (bound path)", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const mock = await startMockReceiver({ http: { art: jpeg(4096), neverEnds: true, declaredLength: 99_999_999 } });
		try {
			const image = await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding, maxBytes: 1024, timeoutMs: 10_000 });
			assert.equal(image, undefined);
			assert.equal(await untilClosed(mock), 0, "the request socket stayed open");
		} finally {
			await mock.close();
		}
	});

	it("lets go of the socket when the status is not 2xx and the body never ends (bound path)", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const mock = await startMockReceiver({ http: { holdOpenStatus: 503 } });
		try {
			assert.equal(await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding, timeoutMs: 10_000 }), undefined);
			assert.equal(await untilClosed(mock), 0, "the request socket stayed open");
		} finally {
			await mock.close();
		}
	});

	it("answers undefined for a 404 (bound path)", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const mock = await startMockReceiver({ http: {} });
		try {
			assert.equal(await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding }), undefined);
		} finally {
			await mock.close();
		}
	});
});

describe("UDP discovery", () => {
	const two: InterfaceTable = { lan0: [entry("192.0.2.10")], lan1: [entry("198.51.100.20")] };

	async function tried(settings: unknown): Promise<string[]> {
		use(settings);
		const errors: EiscpDiscoveryError[] = [];
		await discoverEiscpDevicesStreaming({
			timeout: 50,
			binding: { interfaces: two, platform: "darwin" },
			onError: (e) => errors.push(e),
		});
		return errors.map((e) => e.interfaceAddress).sort();
	}

	// Neither address belongs to this machine, so binding the discovery socket
	// fails and names the address: that is how the scanned set becomes visible.
	it("system mode scans every interface (control)", async () => {
		assert.deepEqual(await tried({ mode: "system" }), ["192.0.2.10", "198.51.100.20"]);
	});

	it("pinned scans only the chosen interface", async () => {
		assert.deepEqual(await tried({ mode: "pinned", interfaces: ["lan1"] }), ["198.51.100.20"]);
	});

	it("priority scans only the first available interface", async () => {
		assert.deepEqual(
			await tried({ mode: "priority", interfaces: ["gone0", "lan0", "lan1"], onNoneAvailable: "system" }),
			["192.0.2.10"],
		);
	});

	it("priority fallback scans everything", async () => {
		assert.deepEqual(
			await tried({ mode: "priority", interfaces: ["gone0"], onNoneAvailable: "system" }),
			["192.0.2.10", "198.51.100.20"],
		);
	});

	it("pinned and missing: discovery fails with the reason", async () => {
		use({ mode: "pinned", interfaces: ["gone0"] });
		await assert.rejects(
			discoverEiscpDevicesStreaming({ timeout: 50, binding: { interfaces: two, platform: "darwin" } }),
			/pinned interface "gone0" is not available/,
		);
	});
});

/**
 * The Linux branch at every socket site. The kernel part is replaced by a hook that hands
 * out a plain `net.Socket` and records what was done with it; what is under test is that
 * each site uses the socket it was given, and that UDP discovery never asks for one.
 */
describe("native device socket at the socket sites (linux, injected native layer)", () => {
	function spy() {
		const created: { socket: net.Socket; connects: number }[] = [];
		const native = {
			interfaces: TABLE,
			platform: "linux",
			createNative: () => ({ ok: true as const, fd: 99 }),
			socketFromFd: () => {
				const socket = new net.Socket();
				const record = { socket, connects: 0 };
				const original = socket.connect.bind(socket) as (...a: unknown[]) => net.Socket;
				socket.connect = ((...args: unknown[]) => {
					record.connects++;
					return original(...args);
				}) as typeof socket.connect;
				created.push(record);
				return socket;
			},
		};
		return { created, native };
	}

	it("the control connection runs over the socket the native layer made", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const mock = await startMockReceiver();
		const { created, native } = spy();
		const t = new EiscpTransport({ host: "127.0.0.1", port: mock.port, binding: native });
		try {
			await t.connect();
			assert.equal(t.getState(), ConnectionState.CONNECTED);
			assert.equal(created.length, 1);
			assert.equal(created[0]!.connects, 1, "connect() ran on the pinned socket, not on a fresh one");
		} finally {
			t.disconnect();
			await mock.close();
		}
	});

	it("the port probe runs over the socket the native layer made", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const mock = await startMockReceiver();
		const { created, native } = spy();
		try {
			assert.equal(await checkPort("127.0.0.1", mock.port, 1000, native), true);
			assert.equal(created.length, 1);
			assert.equal(created[0]!.connects, 1);
		} finally {
			await mock.close();
		}
	});

	it("the cover request runs over the socket the native layer made", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const mock = await startMockReceiver({ http: { art: jpeg(512) } });
		const { created, native } = spy();
		try {
			const image = await fetchCoverOverHttp(hostOf(mock.httpUrl!), undefined, { binding: native });
			assert.ok(image);
			assert.equal(created.length, 1);
			assert.equal(created[0]!.connects, 1);
		} finally {
			await mock.close();
		}
	});

	it("UDP discovery never asks for a native socket (it would leak an fd) and scans the chosen address", async () => {
		use({ mode: "pinned", interfaces: ["lan0"] });
		const { created, native } = spy();
		let asked = 0;
		const errors: EiscpDiscoveryError[] = [];
		await discoverEiscpDevicesStreaming({
			timeout: 50,
			binding: {
				interfaces: { lan0: [entry("192.0.2.10")], lan1: [entry("198.51.100.20")] },
				platform: "linux",
				createNative: () => {
					asked++;
					return native.createNative();
				},
				socketFromFd: native.socketFromFd,
			},
			onError: (e) => errors.push(e),
		});
		assert.equal(asked, 0);
		assert.equal(created.length, 0);
		assert.deepEqual(errors.map((e) => e.interfaceAddress), ["192.0.2.10"]);
	});
});
