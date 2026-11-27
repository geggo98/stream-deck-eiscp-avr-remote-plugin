/**
 * The build step that ships koffi's Linux files (`scripts/copy-koffi.ts`).
 *
 * It has to fail loudly: a plugin packed without the files falls back to system
 * routing on Linux with only a warning in a log, so a silent gap would surface months
 * later as "the VPN setting does nothing". These tests run it against a fake koffi
 * tree, so they need neither the network nor the real package.
 */
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, writeFileSync as writeFile } from "node:fs";
import {
	checkLockedVersion,
	copyKoffi,
	downloadPrebuilt,
	expectedFiles,
	KOFFI_JS_FILES,
	KOFFI_TARGETS,
	MIN_NODE_BYTES,
	verifyLayout,
} from "../scripts/copy-koffi.ts";

let root: string;
let koffiDir: string;
let outDir: string;
let nodeFile: string;

function put(file: string, content: string | Buffer): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "copy-koffi-"));
	koffiDir = join(root, "koffi");
	outDir = join(root, "plugin", "native", "koffi");
	nodeFile = join(root, "koffi.node");
	for (const rel of KOFFI_JS_FILES) put(join(koffiDir, rel), `// ${rel}\n`);
	put(nodeFile, Buffer.alloc(MIN_NODE_BYTES + 10, 1));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("copy-koffi", () => {
	it("writes the loader files and one binary per Linux architecture, and nothing else", () => {
		copyKoffi({ koffiDir, outDir, prebuilt: () => nodeFile });
		for (const rel of expectedFiles()) assert.ok(existsSync(join(outDir, rel)), rel);
		assert.equal(readFileSync(join(outDir, "index.cjs"), "utf8"), "// index.cjs\n");
		assert.deepEqual(
			KOFFI_TARGETS.map((t) => t.triplet),
			["linux_x64", "linux_arm64"],
		);
		assert.ok(!existsSync(join(outDir, "build", "koffi", "darwin_arm64")));
	});

	it("fails when koffi's own layout is not what the copy expects", () => {
		rmSync(join(koffiDir, "src", "koffi", "src", "static.cjs"));
		assert.throws(() => copyKoffi({ koffiDir, outDir, prebuilt: () => nodeFile }), /src\/koffi\/src\/static\.cjs is not in/);
	});

	it("fails when a binary is too small to be a native module", () => {
		put(nodeFile, "<html>404</html>");
		assert.throws(() => copyKoffi({ koffiDir, outDir, prebuilt: () => nodeFile }), /not a native module/);
	});

	it("fails when a prebuilt binary cannot be had, instead of skipping that architecture", () => {
		assert.throws(
			() =>
				copyKoffi({
					koffiDir,
					outDir,
					prebuilt: (t) => {
						if (t.triplet === "linux_arm64") throw new Error("offline");
						return nodeFile;
					},
				}),
			/offline/,
		);
	});

	it("removes what an earlier run left, so an old file cannot ship", () => {
		put(join(outDir, "build", "koffi", "linux_ppc64", "koffi.node"), "stale");
		copyKoffi({ koffiDir, outDir, prebuilt: () => nodeFile });
		assert.ok(!existsSync(join(outDir, "build", "koffi", "linux_ppc64")));
	});

	it("verifyLayout reports the missing file by name", () => {
		copyKoffi({ koffiDir, outDir, prebuilt: () => nodeFile });
		rmSync(join(outDir, "build", "koffi", "linux_x64", "koffi.node"));
		assert.throws(() => verifyLayout(outDir), /build\/koffi\/linux_x64\/koffi\.node is missing/);
	});
});

describe("downloadPrebuilt (the supply-chain checks)", () => {
	const target = KOFFI_TARGETS[0]!;
	let tgz: string;
	let integrity: string;
	let cacheDir: string;

	beforeEach(() => {
		// A real tarball with the member the script extracts.
		const pkgDir = join(root, "tarsrc", "package", target.triplet);
		put(join(pkgDir, "koffi.node"), Buffer.alloc(MIN_NODE_BYTES + 10, 7));
		tgz = join(root, "pkg.tgz");
		const made = spawnSync("tar", ["-czf", tgz, "-C", join(root, "tarsrc"), "package"]);
		assert.equal(made.status, 0, String(made.stderr));
		integrity = `sha512-${createHash("sha512").update(readFileSync(tgz)).digest("base64")}`;
		cacheDir = join(root, "cache");
	});

	const lockWith = (hash: string) => ({
		[`node_modules/${target.pkg}`]: { version: "1.0.0", resolved: "https://example.invalid/pkg.tgz", integrity: hash },
	});

	it("extracts the binary of a tarball whose hash matches the lock file", () => {
		const file = downloadPrebuilt(target, lockWith(integrity), cacheDir, (_url, dest) => copyFileSync(tgz, dest));
		assert.equal(readFileSync(file).length, MIN_NODE_BYTES + 10);
	});

	it("refuses a tarball whose hash differs from the lock file, and caches nothing", () => {
		assert.throws(
			() => downloadPrebuilt(target, lockWith("sha512-AAAA"), cacheDir, (_url, dest) => copyFileSync(tgz, dest)),
			/integrity mismatch/,
		);
		assert.ok(!existsSync(join(cacheDir, `${target.triplet}-1.0.0`, "koffi.node")));
	});

	it("reuses the cache without a second download", () => {
		let downloads = 0;
		const dl = (_url: string, dest: string) => {
			downloads++;
			copyFileSync(tgz, dest);
		};
		const first = downloadPrebuilt(target, lockWith(integrity), cacheDir, dl);
		const second = downloadPrebuilt(target, lockWith(integrity), cacheDir, dl);
		assert.equal(first, second);
		assert.equal(downloads, 1);
	});

	it("does not trust a cached binary that changed since it was verified", () => {
		let downloads = 0;
		const dl = (_url: string, dest: string) => {
			downloads++;
			copyFileSync(tgz, dest);
		};
		const cached = downloadPrebuilt(target, lockWith(integrity), cacheDir, dl);
		writeFile(cached, Buffer.alloc(MIN_NODE_BYTES + 10, 9)); // same size, other bytes
		const again = downloadPrebuilt(target, lockWith(integrity), cacheDir, dl);
		assert.equal(downloads, 2, "a tampered cache entry must be fetched and verified again");
		assert.equal(readFileSync(again)[0], 7);
	});

	it("refuses a lock entry without sha512 integrity", () => {
		assert.throws(() => downloadPrebuilt(target, lockWith("sha1-xx"), cacheDir, () => {}), /sha512 integrity/);
	});
});

describe("checkLockedVersion", () => {
	it("passes for the locked version and fails for any other", () => {
		checkLockedVersion("3.3.7", "3.3.7");
		assert.throws(() => checkLockedVersion("3.3.8", "3.3.7"), /differs from package-lock\.json/);
		assert.throws(() => checkLockedVersion("3.3.7", undefined), /differs/);
	});
});
