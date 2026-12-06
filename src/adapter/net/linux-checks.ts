/**
 * Linux preconditions the plugin cannot fix but can name.
 *
 * Reverse-path filtering: with `rp_filter` 1 (strict) on the LAN interface, a
 * connection bound to it with `SO_BINDTODEVICE` sends its SYN out of the LAN, but the
 * SYN-ACK is dropped silently when the reverse route points into the VPN tunnel.
 * The user then sees a plain timeout. Measured in the spike
 * (docs/interface-binding-spike-2026-11.md): strict mode drops the reply and counts
 * it in `TcpExtIPReversePathFilter`, loose mode (2) works. The kernel applies the
 * larger of `conf/all` and `conf/<interface>`.
 * Limit: this only reads the sysctl; it neither changes it (needs root) nor proves
 * that the reverse route points into a tunnel, so the text says "may".
 */
import { readFileSync } from "node:fs";

/** Sysctl value for a scope (`all` or an interface name), or `undefined` if unreadable. */
export function readRpFilterFromProc(scope: string): number | undefined {
	// An interface name is user-supplied settings data; never let it leave the directory.
	if (!/^[A-Za-z0-9_.:@-]{1,15}$/.test(scope) || scope === "." || scope === "..") return undefined;
	try {
		const n = Number.parseInt(readFileSync(`/proc/sys/net/ipv4/conf/${scope}/rp_filter`, "utf-8").trim(), 10);
		return Number.isFinite(n) ? n : undefined;
	} catch {
		return undefined;
	}
}

/** The value the kernel applies: the larger of `all` and the interface's own. */
export function effectiveRpFilter(
	iface: string,
	read: (scope: string) => number | undefined = readRpFilterFromProc,
): number | undefined {
	const values = [read("all"), read(iface)].filter((v): v is number => v !== undefined);
	return values.length ? Math.max(...values) : undefined;
}

/** A warning when strict reverse-path filtering is in force for `iface`, else `undefined`. */
export function rpFilterWarning(
	iface: string,
	read?: (scope: string) => number | undefined,
): string | undefined {
	return effectiveRpFilter(iface, read) === 1
		? `reverse-path filtering is strict (rp_filter=1) on "${iface}"; replies may be dropped and connections time out. ` +
				`Set net.ipv4.conf.all.rp_filter and net.ipv4.conf.${iface}.rp_filter to 2 (loose).`
		: undefined;
}
