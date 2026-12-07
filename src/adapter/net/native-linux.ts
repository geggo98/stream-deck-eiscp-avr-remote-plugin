/**
 * Linux device binding (Mechanism C1, `docs/interface-binding-spike-2026-11.md`).
 *
 * The routing table ignores a chosen source address on Linux, so the socket is
 * pinned to the interface with `SO_BINDTODEVICE`, which Node cannot set. koffi
 * (a foreign function interface library) calls libc for it. This is the only
 * file that knows koffi, and it never imports it statically: the module must
 * load on macOS and Windows, and a plugin in `system` mode must never pay for
 * (or crash in) native code.
 */
import { createRequire } from "node:module";
import { guardedNative } from "./native-guard.ts";

const AF_INET = 2;
const SOCK_STREAM = 1;
const SOL_SOCKET = 1;
const SO_BINDTODEVICE = 25;
const ENODEV = 19;
/** IFNAMSIZ is 16 including the terminating NUL. */
const MAX_DEVICE_NAME = 15;

/** The small part of koffi that is used. */
export interface KoffiLike {
	load(path: string): { func(signature: string): (...args: unknown[]) => unknown };
	errno?(): number;
}
export type KoffiLoader = () => KoffiLike;

export type DeviceSocketResult =
	| { ok: true; fd: number }
	| { ok: false; kind: "no-such-device" | "mechanism-failed"; detail: string };

let koffiPath: string | undefined;

/**
 * Absolute path of the shipped koffi entry file (the plugin entry point passes
 * `<plugin dir>/native/koffi/index.cjs`; the bundle cannot contain the native
 * binary). The file is required by its absolute path, not looked up by name, so
 * no `node_modules` layout is assumed.
 */
export function setKoffiPath(absolutePath: string | undefined): void {
	koffiPath = absolutePath;
}

export const defaultKoffiLoader: KoffiLoader = () => {
	if (koffiPath === undefined) throw new Error("koffi path not set");
	return createRequire(koffiPath)(koffiPath) as KoffiLike;
};

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Never throws. The caller wraps `{ fd }` in `new net.Socket({ fd })`. */
export function createDeviceBoundSocket(deviceName: string, loader: KoffiLoader = defaultKoffiLoader): DeviceSocketResult {
	try {
		// A name the kernel cannot hold cannot be an interface; no native call needed.
		if (deviceName.length === 0 || deviceName.length > MAX_DEVICE_NAME || deviceName.includes("\0")) {
			return { ok: false, kind: "no-such-device", detail: `"${deviceName}" is not a valid Linux interface name` };
		}

		type Fn = (...args: unknown[]) => unknown;
		let koffi!: KoffiLike;
		let socketFn!: Fn;
		let setsockoptFn!: Fn;
		let closeFn!: Fn;
		const loaded = guardedNative("load koffi", () => {
			koffi = loader();
			const libc = koffi.load("libc.so.6");
			socketFn = libc.func("int socket(int, int, int)");
			setsockoptFn = libc.func("int setsockopt(int, int, int, const void *, uint32_t)");
			closeFn = libc.func("int close(int)");
		});
		if (!loaded.ok) return { ok: false, kind: "mechanism-failed", detail: loaded.detail };

		const created = guardedNative("socket()", () => socketFn(AF_INET, SOCK_STREAM, 0) as number);
		if (!created.ok) return { ok: false, kind: "mechanism-failed", detail: created.detail };
		const fd = created.value;
		if (typeof fd !== "number" || fd < 0) {
			return { ok: false, kind: "mechanism-failed", detail: `socket() returned ${String(fd)}` };
		}

		const closeQuietly = (): void => {
			try {
				// Releasing an fd needs no crash marker, and a refused guard (marker
				// unwritable) is exactly when the fd would otherwise leak.
				const closed = guardedNative("close()", () => closeFn(fd));
				if (!closed.ok) closeFn(fd);
			} catch {
				/* best effort */
			}
		};

		const name = Buffer.from(`${deviceName}\0`);
		let rc: number;
		let errno: number | undefined;
		try {
			const set = guardedNative("setsockopt()", () => {
				const result = setsockoptFn(fd, SOL_SOCKET, SO_BINDTODEVICE, name, name.length) as number;
				// koffi keeps errno of the last call; read it before anything else runs.
				return { result, errno: result !== 0 ? koffi.errno?.() : undefined };
			});
			if (!set.ok) {
				closeQuietly();
				return { ok: false, kind: "mechanism-failed", detail: set.detail };
			}
			rc = set.value.result;
			errno = set.value.errno;
		} catch (error) {
			closeQuietly();
			return { ok: false, kind: "mechanism-failed", detail: describe(error) };
		}

		if (rc !== 0) {
			closeQuietly();
			return errno === ENODEV
				? { ok: false, kind: "no-such-device", detail: `no such device: ${deviceName}` }
				: { ok: false, kind: "mechanism-failed", detail: `setsockopt failed, rc=${rc} errno=${String(errno)}` };
		}
		return { ok: true, fd };
	} catch (error) {
		return { ok: false, kind: "mechanism-failed", detail: describe(error) };
	}
}
