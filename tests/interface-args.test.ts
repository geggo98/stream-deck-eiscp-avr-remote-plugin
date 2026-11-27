/**
 * `--interface` / `--interface-priority` for the scripts (`scripts/lib/interface-args.ts`).
 *
 * The mapping decides whether a hardware run behind a VPN reaches the receiver or
 * quietly measures the tunnel, so the cases that matter are the ones where a typo or a
 * missing interface would otherwise degrade to "no binding".
 */
import { strict as assert } from "node:assert";
import { afterEach, describe, it } from "node:test";
import { setBindingSettingsProvider, makeBoundSocket, setMechanismFailurePolicy } from "../src/adapter/net/index.ts";
import { guardedNative, setGuardDirectory } from "../src/adapter/net/native-guard.ts";
import { defaultKoffiLoader, setKoffiPath } from "../src/adapter/net/native-linux.ts";
import { applyInterfaceArgs, argsFromEnv, bindingFromArgs, extractInterfaceArgs } from "../scripts/lib/interface-args.ts";

afterEach(() => {
	setBindingSettingsProvider(undefined);
	setMechanismFailurePolicy("system");
	setGuardDirectory(undefined);
	setKoffiPath(undefined);
});

const TABLE = { en0: [{ address: "192.168.1.5", netmask: "255.255.255.0", family: "IPv4", internal: false, mac: "", cidr: null }] } as never;

describe("extractInterfaceArgs", () => {
	it("takes the options out wherever they stand and leaves the rest in order", () => {
		const { rest, found } = extractInterfaceArgs(["--host", "h", "--interface", "en0", "state", "--json"]);
		assert.deepEqual(rest, ["--host", "h", "state", "--json"]);
		assert.deepEqual(found, { interface: "en0" });
	});

	it("understands the --name=value form and the priority list", () => {
		const { rest, found } = extractInterfaceArgs(["--interface-priority=en0,utun3", "volume", "5"]);
		assert.deepEqual(rest, ["volume", "5"]);
		assert.deepEqual(found, { priority: "en0,utun3" });
	});

	it("refuses an option without a value instead of eating the next option", () => {
		assert.throws(() => extractInterfaceArgs(["--interface"]), /needs a value/);
		assert.throws(() => extractInterfaceArgs(["--interface", "--json"]), /needs a value/);
	});
});

describe("bindingFromArgs", () => {
	it("maps --interface to a pinned binding", () => {
		assert.deepEqual(bindingFromArgs({ interface: "en0" }), { mode: "pinned", interfaces: ["en0"], onNoneAvailable: "system" });
	});

	it("maps the priority list in order and makes 'none available' an error", () => {
		assert.deepEqual(bindingFromArgs({ priority: "en0, eth1" }), {
			mode: "priority",
			interfaces: ["en0", "eth1"],
			onNoneAvailable: "error",
		});
	});

	it("is system when nothing is asked for", () => {
		assert.equal(bindingFromArgs({}).mode, "system");
	});

	it("refuses both options at once", () => {
		assert.throws(() => bindingFromArgs({ interface: "en0", priority: "en1" }), /not both/);
	});

	it("refuses what the plugin's parser would silently turn into system", () => {
		assert.throws(() => bindingFromArgs({ interface: "../etc" }), /not a usable interface name/);
		assert.throws(() => bindingFromArgs({ interface: "" }), /not a usable interface name/);
		assert.throws(() => bindingFromArgs({ priority: "en0,,en1" }), /not a usable interface name/);
		assert.throws(() => bindingFromArgs({ priority: "" }), /not a usable interface name/);
	});
});

describe("applyInterfaceArgs", () => {
	it("installs the binding for this process, so sockets consult it", () => {
		const rest = applyInterfaceArgs(["--interface", "en0", "state"], {});
		assert.deepEqual(rest, ["state"]);
		const bound = makeBoundSocket("10.0.0.1", { interfaces: TABLE, platform: "darwin" });
		assert.equal(bound.kind, "bound");
		assert.equal(bound.kind === "bound" && bound.localAddress, "192.168.1.5");
	});

	it("fails the connection when the pinned interface is not there", () => {
		applyInterfaceArgs(["--interface", "en9"], {});
		assert.equal(makeBoundSocket("10.0.0.1", { interfaces: TABLE, platform: "darwin" }).kind, "failed");
	});

	it("leaves system routing alone without options", () => {
		applyInterfaceArgs(["state"], {});
		assert.equal(makeBoundSocket("10.0.0.1", { interfaces: TABLE, platform: "darwin" }).kind, "system");
	});

	it("takes the environment when there are no options, and options win over it", () => {
		assert.deepEqual(argsFromEnv({ EISCP_INTERFACE: "en0" }), { interface: "en0" });
		applyInterfaceArgs([], { EISCP_INTERFACE: "en0" });
		assert.equal(makeBoundSocket("10.0.0.1", { interfaces: TABLE, platform: "darwin" }).kind, "bound");
		applyInterfaceArgs(["--interface", "en9"], { EISCP_INTERFACE: "en0" });
		assert.equal(makeBoundSocket("10.0.0.1", { interfaces: TABLE, platform: "darwin" }).kind, "failed");
	});
});

describe("applyInterfaceArgs on Linux (native binding in a script)", () => {
	const LINUX_TABLE = TABLE;

	it("sets up the crash-marker directory the plugin entry point would set", () => {
		applyInterfaceArgs(["--interface", "en0"], {});
		assert.equal(guardedNative("probe", () => 1).ok, true, "a native section would be refused without a guard directory");
	});

	it("points koffi at the installed package", () => {
		applyInterfaceArgs(["--interface", "en0"], {});
		assert.doesNotThrow(() => {
			try {
				defaultKoffiLoader();
			} catch (e) {
				// Loading the native module may fail on this machine; an unset path is the bug.
				if (/koffi path not set/.test((e as Error).message)) throw e;
			}
		});
	});

	it("stops instead of quietly using system routing when the native mechanism fails", () => {
		applyInterfaceArgs(["--interface", "en0"], {});
		const r = makeBoundSocket("10.0.0.1", {
			interfaces: LINUX_TABLE,
			platform: "linux",
			createNative: () => ({ ok: false, kind: "mechanism-failed", detail: "koffi missing" }),
		});
		assert.equal(r.kind, "failed");
	});

	it("without options nothing is set up: system routing, no native policy", () => {
		applyInterfaceArgs(["state"], {});
		assert.equal(guardedNative("probe", () => 1).ok, false);
	});
});
