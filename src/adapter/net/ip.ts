/**
 * IPv4 address as an unsigned 32-bit integer.
 *
 * Lives in the net module, not in network-scanner.ts, because resolve.ts needs it and
 * network-scanner.ts imports the net module: keeping it in the scanner made a cycle
 * (net -> scanner -> discover -> net) that Rollup reported at every build.
 */
export function ipToInt(ip: string): number {
	const parts = ip.split(".").map(Number);
	if (parts.length !== 4) {
		throw new Error(`Invalid IP address: ${ip}`);
	}
	for (const part of parts) {
		if (Number.isNaN(part) || part < 0 || part > 255) {
			throw new Error(`Invalid IP address: ${ip}`);
		}
	}
	return (
		((parts[0]! << 24) |
		(parts[1]! << 16) |
		(parts[2]! << 8) |
		parts[3]!) >>>
		0
	);
}
