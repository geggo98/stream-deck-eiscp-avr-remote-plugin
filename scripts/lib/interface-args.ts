/**
 * `--interface <name>` / `--interface-priority <a,b,c>` for the scripts.
 *
 * Behind a VPN whose route covers the receiver's address, a script reaches the
 * receiver only when its sockets leave through the LAN interface (see
 * `docs/interface-binding-spike-2026-11.md`). The plugin offers that as a setting; the
 * scripts get the same thing as an option and share the plugin's code path, so what a
 * capture script measures is what the plugin does.
 *
 * Mapping, both for this run only and never persisted:
 *  - `--interface en0`            -> `pinned` to `en0`: not available means the connection fails.
 *  - `--interface-priority a,b`   -> `priority` over `a`, `b`, and `onNoneAvailable: "error"`.
 *    A script that was told which interface to use should stop when it cannot, not quietly
 *    use the VPN and measure something else; the plugin's own default is the opposite.
 * The same values may come from `EISCP_INTERFACE` / `EISCP_INTERFACE_PRIORITY`, so a script
 * that does not parse options (the hardware suite) can be steered without editing it.
 * Without any of them nothing changes: `system`, which never loads native code.
 *
 * SDK-free on purpose, like everything the scripts share with `src/adapter`.
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setBindingSettingsProvider, setMechanismFailurePolicy } from "../../src/adapter/net/index.ts";
import { setGuardDirectory } from "../../src/adapter/net/native-guard.ts";
import { setKoffiPath } from "../../src/adapter/net/native-linux.ts";
import { defaultBindingSettings, parseBindingSettings, type NetworkBindingSettings } from "../../src/adapter/net/binding-settings.ts";

export interface InterfaceArgs {
	interface?: string;
	priority?: string;
}

/**
 * Take the interface options out of `argv`.
 * @returns the arguments that are left, and the values found (the last occurrence wins).
 */
export function extractInterfaceArgs(argv: string[]): { rest: string[]; found: InterfaceArgs } {
	const rest: string[] = [];
	const found: InterfaceArgs = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		const inline = /^--(interface|interface-priority)=(.*)$/.exec(arg);
		if (inline) {
			found[inline[1] === "interface" ? "interface" : "priority"] = inline[2]!;
			continue;
		}
		if (arg === "--interface" || arg === "--interface-priority") {
			const value = argv[i + 1];
			if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value`);
			found[arg === "--interface" ? "interface" : "priority"] = value;
			i++;
			continue;
		}
		rest.push(arg);
	}
	return { rest, found };
}

/**
 * The binding the options ask for. Throws a plain message for anything the plugin's own
 * parser would silently turn into `system`: a typo must not run the script unbound.
 */
export function bindingFromArgs(found: InterfaceArgs): NetworkBindingSettings {
	if (found.interface !== undefined && found.priority !== undefined) {
		throw new Error("use either --interface or --interface-priority, not both");
	}
	if (found.interface !== undefined) {
		return validated({ mode: "pinned", interfaces: [found.interface], onNoneAvailable: "system" }, `--interface ${JSON.stringify(found.interface)}`);
	}
	if (found.priority !== undefined) {
		const names = found.priority.split(",").map((n) => n.trim());
		return validated({ mode: "priority", interfaces: names, onNoneAvailable: "error" }, `--interface-priority ${JSON.stringify(found.priority)}`);
	}
	return defaultBindingSettings();
}

function validated(candidate: NetworkBindingSettings, what: string): NetworkBindingSettings {
	const parsed = parseBindingSettings(candidate);
	if (parsed.mode !== candidate.mode || parsed.interfaces.join("\n") !== candidate.interfaces.join("\n")) {
		throw new Error(`${what} is not a usable interface name list`);
	}
	return parsed;
}

/** Environment fallback, so scripts without option parsing can still be steered. */
export function argsFromEnv(env: Record<string, string | undefined>): InterfaceArgs {
	const found: InterfaceArgs = {};
	if (env.EISCP_INTERFACE) found.interface = env.EISCP_INTERFACE;
	if (env.EISCP_INTERFACE_PRIORITY) found.priority = env.EISCP_INTERFACE_PRIORITY;
	return found;
}

/**
 * One call for a script: strip the options from `argv`, install the binding for this
 * process and return the remaining arguments. Options win over the environment.
 */
export function applyInterfaceArgs(argv: string[], env: Record<string, string | undefined> = process.env): string[] {
	const { rest, found } = extractInterfaceArgs(argv);
	const chosen = found.interface !== undefined || found.priority !== undefined ? found : argsFromEnv(env);
	const settings = bindingFromArgs(chosen);
	if (settings.mode !== "system") {
		setBindingSettingsProvider(() => settings);
		prepareNative();
	}
	return rest;
}

/**
 * What the plugin entry point does for the plugin, done for the script: the crash-marker
 * directory and the koffi path (inert unless Linux binds natively), and the strict policy.
 * A script told which interface to use stops when the native mechanism fails instead of
 * quietly using system routing, which may be the VPN.
 */
function prepareNative(): void {
	setMechanismFailurePolicy("error");
	try {
		const dir = join(tmpdir(), "eiscp-scripts-native-guard");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		setGuardDirectory(dir);
	} catch {
		/* the guard refuses native sections without a directory; the strict policy then fails the connect */
	}
	try {
		setKoffiPath(createRequire(import.meta.url).resolve("koffi"));
	} catch {
		/* koffi not installed: same outcome */
	}
}
