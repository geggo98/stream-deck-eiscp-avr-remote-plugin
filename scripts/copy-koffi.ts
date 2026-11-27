#!/usr/bin/env tsx
/**
 * Put the small part of koffi the Linux runtime needs next to the bundle:
 * `<plugin dir>/native/koffi/`. koffi is a native-code library; Rollup cannot
 * bundle it (it loads a `.node` file at run time), so `rollup.config.mjs` marks it
 * external and this step ships it as files. Only Linux uses it
 * (`src/adapter/net/native-linux.ts`), so only the Linux prebuilt binaries go in:
 *
 *   native/koffi/index.cjs                          entry point, loaded by plugin.ts
 *   native/koffi/package.json
 *   native/koffi/src/koffi/index.cjs                the loader behind it
 *   native/koffi/src/koffi/src/static.cjs
 *   native/koffi/build/koffi/linux_x64/koffi.node   found by the loader's `build/koffi` search
 *   native/koffi/build/koffi/linux_arm64/koffi.node
 *
 * Where the binaries come from. koffi 3 no longer carries them: they are separate
 * packages (`@koromix/koffi-linux-x64`, `-arm64`) that npm installs only on a
 * matching OS, so a macOS or Windows machine does not have them. They are taken from
 * `node_modules` when installed (Linux CI), and otherwise downloaded from the
 * `resolved` URL in `package-lock.json` and checked against its `integrity` hash —
 * the same bytes `npm ci` would have installed. A download is cached under
 * `node_modules/.cache/koffi-prebuilds`.
 *
 * Fails loudly, with a non-zero exit: a missing file, a size that cannot be a native
 * module, a hash mismatch or a koffi version that differs from the lock file all stop
 * the build. A plugin built without the files would silently fall back to system
 * routing on Linux, and nobody would notice until a VPN user asked.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_DIR = join(PROJECT_ROOT, "de.schwetschke.sd.eiscp-avr-remote.sdPlugin");

/** JavaScript the loader needs, relative to the koffi package root. Copied verbatim. */
export const KOFFI_JS_FILES = ["index.cjs", "package.json", "src/koffi/index.cjs", "src/koffi/src/static.cjs"];

export interface KoffiTarget {
	/** npm package that carries the prebuilt binary. */
	pkg: string;
	/** Directory name koffi searches under `build/koffi/`. */
	triplet: string;
}

export const KOFFI_TARGETS: KoffiTarget[] = [
	{ pkg: "@koromix/koffi-linux-x64", triplet: "linux_x64" },
	{ pkg: "@koromix/koffi-linux-arm64", triplet: "linux_arm64" },
];

/** A real koffi.node is about 1.1 MB; anything this small is an error page or a stub. */
export const MIN_NODE_BYTES = 200_000;

export interface CopyKoffiOptions {
	/** koffi package directory (`node_modules/koffi`). */
	koffiDir: string;
	/** Output directory (`<plugin dir>/native/koffi`). */
	outDir: string;
	/** Absolute path of the prebuilt `koffi.node` for a target; throws if it cannot be had. */
	prebuilt: (target: KoffiTarget) => string;
}

/** What the output must contain; also the check run after copying. */
export function expectedFiles(): string[] {
	return [...KOFFI_JS_FILES, ...KOFFI_TARGETS.map((t) => `build/koffi/${t.triplet}/koffi.node`)];
}

export function verifyLayout(outDir: string): void {
	for (const rel of expectedFiles()) {
		const file = join(outDir, rel);
		if (!existsSync(file)) throw new Error(`koffi layout: ${rel} is missing in ${outDir}`);
		if (rel.endsWith(".node") && statSync(file).size < MIN_NODE_BYTES) {
			throw new Error(`koffi layout: ${rel} is only ${statSync(file).size} bytes, not a native module`);
		}
	}
}

export function copyKoffi(options: CopyKoffiOptions): void {
	const { koffiDir, outDir } = options;
	// Start clean: a file left from an older koffi must not survive into the next pack.
	rmSync(outDir, { recursive: true, force: true });
	for (const rel of KOFFI_JS_FILES) {
		const from = join(koffiDir, rel);
		if (!existsSync(from)) {
			throw new Error(`koffi layout: ${rel} is not in ${koffiDir}; the package layout changed, update scripts/copy-koffi.ts`);
		}
		mkdirSync(dirname(join(outDir, rel)), { recursive: true });
		copyFileSync(from, join(outDir, rel));
	}
	for (const target of KOFFI_TARGETS) {
		const to = join(outDir, "build", "koffi", target.triplet, "koffi.node");
		mkdirSync(dirname(to), { recursive: true });
		copyFileSync(options.prebuilt(target), to);
	}
	verifyLayout(outDir);
}

interface LockEntry {
	version?: string;
	resolved?: string;
	integrity?: string;
}

/** Fetch `url` into `dest`; throws on failure. Injected in tests. */
export type Download = (url: string, dest: string) => void;

const curlDownload: Download = (url, dest) => {
	const fetched = spawnSync("curl", ["--silent", "--show-error", "--fail", "--location", "--max-time", "120", "--output", dest, url], {
		encoding: "utf8",
	});
	if (fetched.status !== 0) throw new Error(`downloading ${url} failed: ${fetched.stderr || `exit ${fetched.status}`}`);
};

const sha512Hex = (file: string): string => createHash("sha512").update(readFileSync(file)).digest("hex");

/** The installed koffi must be the one the lock file pins; otherwise the lock file's hashes say nothing about it. */
export function checkLockedVersion(installed: string, locked: string | undefined): void {
	if (locked !== installed) throw new Error(`installed koffi ${installed} differs from package-lock.json (${locked})`);
}

/**
 * Download one prebuilt package, verify it against the lock file and extract its binary.
 * A cached binary is reused only when it still matches the hash recorded next to it when
 * it was extracted from a verified tarball, so a truncated or replaced file is not shipped.
 */
export function downloadPrebuilt(
	target: KoffiTarget,
	lock: Record<string, LockEntry>,
	cacheDir: string,
	download: Download = curlDownload,
): string {
	const entry = lock[`node_modules/${target.pkg}`];
	if (!entry?.resolved || !entry.integrity?.startsWith("sha512-")) {
		throw new Error(`${target.pkg} is not in package-lock.json with a resolved URL and sha512 integrity`);
	}
	const cached = join(cacheDir, `${target.triplet}-${entry.version}`, "koffi.node");
	const sidecar = `${cached}.sha512`;
	if (existsSync(cached) && statSync(cached).size >= MIN_NODE_BYTES && existsSync(sidecar) && readFileSync(sidecar, "utf8").trim() === sha512Hex(cached)) {
		return cached;
	}

	const tmp = join(cacheDir, `${target.triplet}-${entry.version}.tmp-${process.pid}`);
	rmSync(tmp, { recursive: true, force: true });
	mkdirSync(tmp, { recursive: true });
	const tgz = join(tmp, "pkg.tgz");
	download(entry.resolved, tgz);
	const digest = `sha512-${createHash("sha512").update(readFileSync(tgz)).digest("base64")}`;
	if (digest !== entry.integrity) throw new Error(`${target.pkg}: integrity mismatch (got ${digest}, lock file says ${entry.integrity})`);
	const member = `package/${target.triplet}/koffi.node`;
	const untar = spawnSync("tar", ["-xzf", tgz, "-C", tmp, member], { encoding: "utf8" });
	if (untar.status !== 0) throw new Error(`extracting ${member} failed: ${untar.stderr || `exit ${untar.status}`}`);
	const extracted = join(tmp, member);
	const final = dirname(cached);
	mkdirSync(final, { recursive: true });
	copyFileSync(extracted, cached);
	writeFileSync(sidecar, `${sha512Hex(cached)}\n`);
	rmSync(tmp, { recursive: true, force: true });
	return cached;
}

function main(): void {
	const koffiDir = join(PROJECT_ROOT, "node_modules", "koffi");
	if (!existsSync(join(koffiDir, "package.json"))) throw new Error("node_modules/koffi is missing; run npm ci");
	const koffiVersion = (JSON.parse(readFileSync(join(koffiDir, "package.json"), "utf8")) as { version: string }).version;
	const lock = (JSON.parse(readFileSync(join(PROJECT_ROOT, "package-lock.json"), "utf8")) as { packages: Record<string, LockEntry> }).packages;
	const locked = lock["node_modules/koffi"]?.version;
	checkLockedVersion(koffiVersion, locked);

	const cacheDir = join(PROJECT_ROOT, "node_modules", ".cache", "koffi-prebuilds");
	copyKoffi({
		koffiDir,
		outDir: join(PLUGIN_DIR, "native", "koffi"),
		prebuilt: (target) => {
			const installed = join(PROJECT_ROOT, "node_modules", target.pkg, target.triplet, "koffi.node");
			return existsSync(installed) ? installed : downloadPrebuilt(target, lock, cacheDir);
		},
	});
	console.log(`koffi ${koffiVersion}: native/koffi written (${expectedFiles().length} files)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		main();
	} catch (error) {
		console.error(`copy-koffi: ${(error as Error).message}`);
		process.exit(1);
	}
}
