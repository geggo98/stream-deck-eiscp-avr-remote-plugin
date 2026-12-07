/**
 * Choosing the interface for a connection: a pure function of the settings and
 * the machine's interface table, so tests never depend on the real machine.
 */
import type { NetworkInterfaceInfo } from "node:os";
import { ipToInt } from "./ip.ts";
import type { NetworkBindingSettings } from "./binding-settings.ts";

/** The shape of `os.networkInterfaces()`. */
export type InterfaceTable = Record<string, NetworkInterfaceInfo[] | undefined>;

export type BindMechanism = "local-address" | "native-device";

export type BindingResolution =
	| { kind: "system" }
	| { kind: "bound"; name: string; address: string; mechanism: BindMechanism }
	/** The caller must fail the connection (pinned, or priority with `onNoneAvailable: "error"`). */
	| { kind: "unavailable"; reason: string }
	/** The caller uses system routing and logs the reason (priority with `onNoneAvailable: "system"`). */
	| { kind: "fallback"; reason: string };

/** IPv4 address of an interface that counts as available, or undefined. */
function availableAddress(table: InterfaceTable, name: string): string | undefined {
	const entries = table[name];
	if (!entries) return undefined;
	for (const entry of entries) {
		// Older Node reported the family as the number 4.
		const v4 = entry.family === "IPv4" || (entry.family as unknown) === 4;
		if (v4 && !entry.internal) return entry.address;
	}
	return undefined;
}

/**
 * Mechanism B (`localAddress`) is measured to work on macOS and Windows; on
 * Linux the routing table ignores the source address, so only
 * `SO_BINDTODEVICE` helps there.
 */
export function mechanismFor(platform: string): BindMechanism {
	return platform === "linux" ? "native-device" : "local-address";
}

/**
 * @param skip - interfaces the kernel refused a moment after the OS listed them
 *   (`ENODEV`); `priority` mode moves on to the next entry, `pinned` has none to try.
 */
export function resolveBinding(
	settings: NetworkBindingSettings,
	table: InterfaceTable,
	platform: string,
	skip: ReadonlySet<string> = new Set(),
): BindingResolution {
	if (settings.mode === "system") return { kind: "system" };
	const mechanism = mechanismFor(platform);

	if (settings.mode === "pinned") {
		const name = settings.interfaces[0];
		const address = name === undefined ? undefined : availableAddress(table, name);
		if (name === undefined || address === undefined) {
			return {
				kind: "unavailable",
				reason: `pinned interface "${name ?? ""}" is not available (no active IPv4 address)`,
			};
		}
		return { kind: "bound", name, address, mechanism };
	}

	for (const name of settings.interfaces) {
		if (skip.has(name)) continue;
		const address = availableAddress(table, name);
		if (address !== undefined) return { kind: "bound", name, address, mechanism };
	}
	const reason = `none of the interfaces [${settings.interfaces.join(", ")}] is available`;
	return settings.onNoneAvailable === "error" ? { kind: "unavailable", reason } : { kind: "fallback", reason };
}

export interface CandidateInterface {
	name: string;
	address: string;
	netmask: string;
	/** The interface whose subnet contains the target host: the suggested first choice. */
	suggested: boolean;
}

function prefixLength(netmask: string): number {
	let n = ipToInt(netmask);
	let bits = 0;
	while (n & 0x80000000) {
		bits++;
		n = (n << 1) >>> 0;
	}
	return bits;
}

/**
 * Interfaces the user can choose from: non-internal, with an IPv4 address.
 * With a target host, the one whose subnet contains it comes first and is
 * marked `suggested`; the longest prefix wins, so a /24 LAN beats a /8 tunnel.
 */
export function listCandidateInterfaces(table: InterfaceTable, targetHost?: string): CandidateInterface[] {
	const out: CandidateInterface[] = [];
	for (const name of Object.keys(table).sort()) {
		const address = availableAddress(table, name);
		if (address === undefined) continue;
		const entry = table[name]!.find((e) => e.address === address)!;
		out.push({ name, address, netmask: entry.netmask, suggested: false });
	}
	if (targetHost === undefined) return out;

	let target: number;
	try {
		target = ipToInt(targetHost);
	} catch {
		return out;
	}
	let best = -1;
	let bestBits = -1;
	out.forEach((c, i) => {
		try {
			const mask = ipToInt(c.netmask);
			if (((ipToInt(c.address) & mask) >>> 0) !== ((target & mask) >>> 0)) return;
			const bits = prefixLength(c.netmask);
			if (bits > bestBits) {
				best = i;
				bestBits = bits;
			}
		} catch {
			/* a malformed entry cannot be a suggestion */
		}
	});
	if (best < 0) return out;
	const [chosen] = out.splice(best, 1);
	chosen!.suggested = true;
	return [chosen!, ...out];
}
