/**
 * Entry point of the interface binding: every socket site asks
 * `makeBoundSocket` before it connects.
 *
 * Two kinds of failure are kept apart on purpose:
 * - a **missing interface** is a configuration outcome and follows the mode
 *   rules (`pinned` fails, `priority` follows `onNoneAvailable`);
 * - a failing **mechanism** (koffi absent, a native call failing, native mode
 *   disabled after a crash) is not the user's mistake, so the plugin keeps
 *   working over system routing, warns and shows a status.
 * Nothing in here throws into the caller.
 */
import { closeSync } from "node:fs";
import net from "node:net";
import { networkInterfaces } from "node:os";
import { defaultBindingSettings, type NetworkBindingSettings } from "./binding-settings.ts";
import { createDeviceBoundSocket, type DeviceSocketResult } from "./native-linux.ts";
import { rpFilterWarning } from "./linux-checks.ts";
import { resolveBinding, type InterfaceTable, type BindMechanism } from "./resolve.ts";
import { getBindStatus, reportBindStatus } from "./status.ts";

export type BoundSocketResult =
	| { kind: "system" }
	/**
	 * `local-address`: pass `localAddress` to `net.connect`; there is no socket yet.
	 * `native-device`: `socket` is already pinned to the device; call `socket.connect({ host, port })`.
	 */
	| {
			kind: "bound";
			name: string;
			mechanism: BindMechanism;
			/** The interface's IPv4 address (UDP discovery scans only this one). */
			address: string;
			localAddress?: string;
			socket?: net.Socket;
	  }
	| { kind: "failed"; error: Error };

/** Injection points for the machine, so tests need neither a real table nor a real kernel. */
export interface MakeBoundSocketOptions {
	interfaces?: InterfaceTable;
	platform?: string;
	createNative?: (deviceName: string) => DeviceSocketResult;
	socketFromFd?: (fd: number) => net.Socket;
	/**
	 * UDP discovery needs the interface, not a socket: skip the native device
	 * socket (it would leak a file descriptor) and report `localAddress`.
	 */
	udp?: boolean;
	/** Reads one `rp_filter` sysctl value (`undefined` when absent); tests inject it. */
	readRpFilter?: (scope: string) => number | undefined;
}

/**
 * The refusal to connect that a missing interface (or, under the `error` policy, a
 * failing mechanism) produces. A class of its own so a caller can tell it from a
 * blocked network: the Device IP dropdown must not send the user to the macOS
 * firewall settings for a setting they chose themselves.
 */
export class BindingUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "BindingUnavailableError";
	}
}

let provider: () => NetworkBindingSettings = defaultBindingSettings;

/**
 * What a failing *mechanism* (not a missing interface) does.
 * `system` (the plugin): keep working over system routing, with a warning.
 * `error` (the scripts): fail, because a script that was told which interface to use
 * must not quietly measure the VPN route instead.
 */
export type MechanismFailurePolicy = "system" | "error";
let mechanismFailurePolicy: MechanismFailurePolicy = "system";

export function setMechanismFailurePolicy(policy: MechanismFailurePolicy): void {
	mechanismFailurePolicy = policy;
}

export function setBindingSettingsProvider(fn: (() => NetworkBindingSettings) | undefined): void {
	provider = fn ?? defaultBindingSettings;
}

function currentSettings(): NetworkBindingSettings {
	try {
		return provider();
	} catch {
		return defaultBindingSettings();
	}
}

/**
 * @param targetHost - the receiver; reserved for callers that log it. The
 *   decision depends on the settings only: the user chose the interface.
 */
export function makeBoundSocket(_targetHost: string, options: MakeBoundSocketOptions = {}): BoundSocketResult {
	try {
		const settings = currentSettings();
		if (settings.mode === "system") {
			// The cheap check; leave the status honest if it said otherwise before.
			if (getBindStatus().mode !== "system") reportBindStatus({ mode: "system", native: "not-needed" });
			return { kind: "system" };
		}
		const platform = options.platform ?? process.platform;
		const table = options.interfaces ?? networkInterfaces();
		// Interfaces the kernel refused after the OS listed them; `priority` then tries the next one.
		const refused = new Set<string>();
		// Each pass refuses one more listed interface, so the list's length bounds the loop even if a bug stopped `refused` from being honoured.
		for (let attempt = 0; attempt <= settings.interfaces.length; attempt++) {
			const resolution = resolveBinding(settings, table, platform, refused);

			switch (resolution.kind) {
				case "system":
					return { kind: "system" };
				case "unavailable":
					reportBindStatus({ mode: settings.mode, native: "not-needed", warning: resolution.reason });
					return { kind: "failed", error: new BindingUnavailableError(`Network interface binding: ${resolution.reason}`) };
				case "fallback":
					reportBindStatus({
						mode: settings.mode,
						native: "not-needed",
						warning: `${resolution.reason}; using system routing`,
					});
					return { kind: "system" };
				case "bound":
					break;
			}

			const active = { name: resolution.name, address: resolution.address, mechanism: resolution.mechanism };
			if (resolution.mechanism === "local-address") {
				reportBindStatus({ mode: settings.mode, active, native: "not-needed" });
				return { kind: "bound", name: resolution.name, mechanism: "local-address", address: resolution.address, localAddress: resolution.address };
			}

			if (options.udp) {
				reportBindStatus({ mode: settings.mode, active, native: "not-needed" });
				return {
					kind: "bound",
					name: resolution.name,
					mechanism: resolution.mechanism,
					address: resolution.address,
					localAddress: resolution.address,
				};
			}

			// Native path (Linux).
			if (settings.nativeDisabled) {
				reportBindStatus({
					mode: settings.mode,
					native: "disabled",
					warning: `native interface binding is disabled (${settings.nativeDisabled.reason}); using system routing`,
				});
				return { kind: "system" };
			}
			const native = (options.createNative ?? createDeviceBoundSocket)(resolution.name);
			if (native.ok) {
				try {
					const socket = (options.socketFromFd ?? ((fd: number) => new net.Socket({ fd })))(native.fd);
					reportBindStatus({ mode: settings.mode, active, native: "ok", warning: rpFilterWarning(resolution.name, options.readRpFilter) });
					return { kind: "bound", name: resolution.name, mechanism: "native-device", address: resolution.address, socket };
				} catch (error) {
					// The fd is ours until a Socket owns it; Node does not close one it failed to adopt.
					try {
						closeSync(native.fd);
					} catch {
						/* already closed */
					}
					return systemBecauseMechanismFailed(settings, `cannot adopt the socket: ${(error as Error).message}`);
				}
			}
			if (native.kind === "no-such-device") {
				// Listed by the OS a moment ago, refused by the kernel now: a missing interface, so mode rules apply.
				if (settings.mode === "priority") {
					// The list is ordered for exactly this: the next entry is the next-best choice.
					refused.add(resolution.name);
					continue;
				}
				const reason = `interface "${resolution.name}" is not available (${native.detail})`;
				if (settings.mode === "pinned" || settings.onNoneAvailable === "error") {
					reportBindStatus({ mode: settings.mode, native: "ok", warning: reason });
					return { kind: "failed", error: new BindingUnavailableError(`Network interface binding: ${reason}`) };
				}
				reportBindStatus({ mode: settings.mode, native: "ok", warning: `${reason}; using system routing` });
				return { kind: "system" };
			}
			return systemBecauseMechanismFailed(settings, native.detail);
		}
		return systemBecauseMechanismFailed(settings, "no interface could be bound");
	} catch (error) {
		// Last net: the binding must never take the plugin down.
		try {
			reportBindStatus({
				mode: "system",
				native: "unavailable",
				warning: `interface binding failed unexpectedly: ${(error as Error).message}; using system routing`,
			});
		} catch {
			/* nothing left to do */
		}
		return { kind: "system" };
	}
}

function systemBecauseMechanismFailed(settings: NetworkBindingSettings, detail: string): BoundSocketResult {
	if (mechanismFailurePolicy === "error") {
		reportBindStatus({ mode: settings.mode, native: "unavailable", warning: `native interface binding failed (${detail})` });
		return { kind: "failed", error: new BindingUnavailableError(`Network interface binding: native binding failed (${detail})`) };
	}
	reportBindStatus({
		mode: settings.mode,
		native: "unavailable",
		warning: `native interface binding failed (${detail}); using system routing`,
	});
	return { kind: "system" };
}
