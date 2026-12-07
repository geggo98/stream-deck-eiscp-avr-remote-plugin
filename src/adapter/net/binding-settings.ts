/**
 * Settings for the opt-in network interface binding.
 *
 * A VPN route that is more specific than the LAN route sends the plugin's
 * traffic into the tunnel (`docs/interface-binding-spike-2026-11.md`). The user
 * can therefore choose the interface the sockets leave through. Everything
 * here is **opt-in**: the default is `system`, which is today's behaviour.
 *
 * The value comes out of the plugin's global settings, i.e. out of a JSON file
 * a user (or an older version) may have edited, so it is parsed defensively:
 * anything missing, malformed or oversized means `system`. A broken value
 * must never turn into a binding to some interface nobody chose.
 */

export type BindingMode = "system" | "priority" | "pinned";
export type OnNoneAvailable = "system" | "error";

export interface NativeDisabled {
	/** ISO timestamp of the detected crash. */
	at: string;
	/** Human-readable reason, shown in the Property Inspector. */
	reason: string;
}

export interface NetworkBindingSettings {
	mode: BindingMode;
	/** Interface names in priority order (`priority`), or exactly one (`pinned`). */
	interfaces: string[];
	/** `priority` only: what happens when none of the listed interfaces is available. */
	onNoneAvailable: OnNoneAvailable;
	/** Set after a native crash; native binding then counts as unavailable. */
	nativeDisabled?: NativeDisabled;
}

/** More entries than this are not a priority list but a corrupt value. */
export const MAX_INTERFACES = 16;
/** Windows names such as "vEthernet (Default Switch)" are the long ones; Linux caps at 15. */
export const MAX_INTERFACE_NAME_LENGTH = 64;
const MAX_TEXT_LENGTH = 256;

/**
 * Conservative on purpose: letters, digits and the punctuation real interface
 * names use (`en0`, `Wi-Fi`, `Ethernet 2`, `vEthernet (WSL)`, `br-1a2b`, `eth0.100`,
 * `wlp3s0:1`). No control characters, no path separators, no NUL.
 */
// matches:  "en0", "Ethernet 2", "vEthernet (Default Switch)"
const INTERFACE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:()-]*$/;

export function isValidInterfaceName(name: unknown): name is string {
	return (
		typeof name === "string" &&
		name.length > 0 &&
		name.length <= MAX_INTERFACE_NAME_LENGTH &&
		INTERFACE_NAME.test(name) &&
		name === name.trim()
	);
}

export function defaultBindingSettings(): NetworkBindingSettings {
	return { mode: "system", interfaces: [], onNoneAvailable: "system" };
}

function parseNativeDisabled(value: unknown): NativeDisabled | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { at, reason } = value as Record<string, unknown>;
	if (typeof at !== "string" || typeof reason !== "string") return undefined;
	return { at: at.slice(0, MAX_TEXT_LENGTH), reason: reason.slice(0, MAX_TEXT_LENGTH) };
}

/**
 * Turn an unknown stored value into settings that are safe to act on.
 *
 * The crash flag is kept even when the rest is invalid: it records a fact
 * about the native code, not a preference, and dropping it would re-enable a
 * mechanism that already crashed the process.
 */
export function parseBindingSettings(value: unknown): NetworkBindingSettings {
	const fallback = defaultBindingSettings();
	if (typeof value !== "object" || value === null || Array.isArray(value)) return fallback;
	const raw = value as Record<string, unknown>;
	const nativeDisabled = parseNativeDisabled(raw.nativeDisabled);
	if (nativeDisabled) fallback.nativeDisabled = nativeDisabled;

	const mode = raw.mode;
	if (mode !== "system" && mode !== "priority" && mode !== "pinned") return fallback;
	if (mode === "system") return fallback;

	// A missing onNoneAvailable is "never touched" and takes the default; a
	// present but unknown one is a corrupt value.
	const none = raw.onNoneAvailable ?? "system";
	if (none !== "system" && none !== "error") return fallback;

	if (!Array.isArray(raw.interfaces) || raw.interfaces.length > MAX_INTERFACES) return fallback;
	const names: string[] = [];
	for (const entry of raw.interfaces) {
		if (!isValidInterfaceName(entry)) return fallback;
		if (!names.includes(entry)) names.push(entry);
	}
	if (names.length === 0) return fallback;
	// "Exactly one interface": two names are not a pin, they are a corrupt value.
	if (mode === "pinned" && names.length !== 1) return fallback;

	const parsed: NetworkBindingSettings = { mode, interfaces: names, onNoneAvailable: none };
	if (nativeDisabled) parsed.nativeDisabled = nativeDisabled;
	return parsed;
}
