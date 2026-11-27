/**
 * Tests for the **built bundle**, which nothing else in this suite looks at.
 *
 * The gap this closes: every other test imports TypeScript sources directly (Node
 * 24 strips the types), so the bundler is never exercised. A bundler that emitted
 * *legacy* decorators, or silently lowered class fields because `target` slipped,
 * would leave all 520 other tests green and break the plugin at runtime — which is
 * exactly the failure mode that made the choice of transpiler load-bearing (see
 * docs/bundler-analysis-2026-07.md).
 *
 * The checks are deliberately toolchain-neutral, so they keep meaning if the bundle
 * step ever moves off Rollup:
 *
 *  1. the bundle parses under this Node (`node --check`),
 *  2. it carries the *standard* decorator context (`addInitializer`, `kind:"class"`),
 *     property literals that survive minification and that legacy emit has no
 *     equivalent for,
 *  3. it evaluates far enough to register every action in the manifest.
 *
 * And (4) the harness proves its own signal: the same probe against a deliberately
 * broken setup must fail. Without that, (3) would be a test that cannot fail — the
 * exit code is useless here, because the plugin's own uncaughtException net swallows
 * a failed registration and still exits 0.
 *
 * CI builds before it tests, so the artifact is there. Locally it may not be; the
 * suite then reports that rather than passing quietly.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expectedFiles } from "../scripts/copy-koffi.ts";

const PLUGIN_DIR = resolve(import.meta.dirname, "../de.schwetschke.sd.eiscp-avr-remote.sdPlugin");
const BUNDLE = join(PLUGIN_DIR, "bin/plugin.js");
const MANIFEST = join(PLUGIN_DIR, "manifest.json");

const built = existsSync(BUNDLE);

/**
 * Run the bundle in a throwaway directory. The SDK resolves `manifest.json` from
 * the working directory and writes its log next to it, so this both isolates the
 * run from the real plugin's logs and lets the manifest be withheld on purpose.
 */
function runBundle(options: { withManifest: boolean }): { status: number | null; log: string } {
	const dir = mkdtempSync(join(tmpdir(), "eiscp-bundle-"));
	try {
		if (options.withManifest) copyFileSync(MANIFEST, join(dir, "manifest.json"));
		const result = spawnSync(process.execPath, [BUNDLE], { cwd: dir, encoding: "utf-8", timeout: 30_000 });
		const logDir = join(dir, "logs");
		const log = existsSync(logDir)
			? readdirSync(logDir)
					.map((file) => readFileSync(join(logDir, file), "utf-8"))
					.join("\n")
			: "";
		return { status: result.status, log };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * Run a *copy* of the bundle that has no `native/koffi` next to it, the way a plugin
 * installed without the native files (or on a platform that never needs them) runs.
 * The koffi path is derived from the bundle's own location, so only a relocated copy
 * can prove nothing depends on the directory being there.
 */
function runBundleWithoutNative(): { log: string; native: "present" | "absent" } {
	const dir = mkdtempSync(join(tmpdir(), "eiscp-bundle-nonative-"));
	try {
		mkdirSync(join(dir, "plugin"), { recursive: true });
		cpSync(join(PLUGIN_DIR, "bin"), join(dir, "plugin", "bin"), { recursive: true });
		copyFileSync(MANIFEST, join(dir, "plugin", "manifest.json"));
		const result = spawnSync(process.execPath, [join(dir, "plugin", "bin", "plugin.js")], {
			cwd: join(dir, "plugin"),
			encoding: "utf-8",
			timeout: 30_000,
		});
		void result;
		const logDir = join(dir, "plugin", "logs");
		const log = existsSync(logDir)
			? readdirSync(logDir)
					.map((file) => readFileSync(join(logDir, file), "utf-8"))
					.join("\n")
			: "";
		return { log, native: existsSync(join(dir, "plugin", "native")) ? "present" : "absent" };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("built bundle", { skip: built ? false : "run `npm run build` first" }, () => {
	it("parses under this Node", () => {
		// Catches an emit the runtime cannot even read — a real failure mode: a
		// transpiler without a standard-decorator transform leaves `@action(...) class`
		// in the output and still exits 0.
		const check = spawnSync(process.execPath, ["--check", BUNDLE], { encoding: "utf-8" });
		assert.equal(check.status, 0, `node --check failed:\n${check.stderr}`);
	});

	it("applies decorators with a standard context object", () => {
		// Standard decorators are called with (value, context); legacy emit passes the
		// target alone and has no context, so neither literal below can appear. Both
		// survive minification because they are property/string literals, and both are
		// emitted by tslib and by esbuild's lowering — so this holds across bundlers.
		const bundle = readFileSync(BUNDLE, "utf-8");
		assert.ok(bundle.includes("addInitializer"), "no decorator context — legacy decorator emit?");
		assert.ok(
			bundle.includes('kind:"class"') || bundle.includes('kind: "class"'),
			"no class-decorator context kind — legacy decorator emit?",
		);
	});

	it("registers every action in the manifest when it runs", () => {
		// `registerAction` throws for a UUID that is not in the manifest, and the
		// "passive name discovery registered" line comes *after* every registration in
		// plugin.ts — so reaching it is proof that all of them succeeded. A decorator
		// regression that lost the UUIDs would stop short of it.
		const { log } = runBundle({ withManifest: true });
		assert.match(log, /passive name discovery registered/, `registration did not complete:\n${log}`);
		// Derived, not typed in: this count used to be a literal in the test name and
		// went stale the first time an action was added. The manifest and the catalog
		// are both generated from the same source, so a mismatch here means the
		// generator did not run.
		const manifest = JSON.parse(
			readFileSync(new URL("../de.schwetschke.sd.eiscp-avr-remote.sdPlugin/manifest.json", import.meta.url), "utf-8"),
		) as { Actions: unknown[] };
		assert.ok(manifest.Actions.length > 20, `expected the full action set, found ${manifest.Actions.length}`);
		assert.doesNotMatch(log, /uncaught exception/i, `the bundle threw while loading:\n${log}`);
		// Not connecting is expected: there is no Stream Deck to talk to here.
		assert.match(log, /missing command line arguments/, "expected the connection to fail without Stream Deck");
	});

	it("does not contain koffi: it is external and loaded by path", () => {
		// A static import would pull koffi's loader into the bundle, which then looks for
		// a .node file next to bin/ that is not there, on every platform, at start-up.
		const bundle = readFileSync(BUNDLE, "utf-8");
		assert.doesNotMatch(bundle, /require\(\s*["']koffi["']\s*\)/, "static require of koffi");
		assert.doesNotMatch(bundle, /from\s*["']koffi["']/, "static import of koffi");
		assert.doesNotMatch(bundle, /import\s*["']koffi["']/, "side-effect import of koffi (terser drops unused bindings)");
		assert.doesNotMatch(bundle, /import\(\s*["']koffi["']\s*\)/, "dynamic import of koffi by name");
		// The way it is meant to be reached, so the check above cannot pass on a bundle
		// that lost the feature altogether.
		assert.ok(bundle.includes("native/koffi/index.cjs"), "the shipped koffi path is not in the bundle");
	});

	it("starts and registers every action in system mode without native/koffi", () => {
		// Default settings are `system`, which must never touch the native files: this
		// copy has none, and registration has to complete all the same.
		const { log, native } = runBundleWithoutNative();
		assert.equal(native, "absent", "the harness must not have a native directory");
		assert.match(log, /passive name discovery registered/, `registration did not complete:\n${log}`);
		assert.doesNotMatch(log, /uncaught exception/i, log);
		assert.doesNotMatch(log, /koffi/i, `system mode must not mention koffi:\n${log}`);
	});

	it("ships the koffi files the Linux runtime needs", { skip: existsSync(join(PLUGIN_DIR, "native")) ? false : "native/koffi is written by `npm run build`" }, () => {
		for (const rel of expectedFiles()) {
			assert.ok(existsSync(join(PLUGIN_DIR, "native", "koffi", rel)), `native/koffi/${rel} is missing`);
		}
	});

	it("would notice if registration broke", () => {
		// The self-check. Same probe, manifest withheld, so `registerAction` throws:
		// the assertions above must be able to see that. Note the exit code stays 0
		// either way — the plugin's own uncaughtException handler keeps it alive — which
		// is precisely why the test above reads the log rather than the status.
		const { status, log } = runBundle({ withManifest: false });
		assert.match(log, /uncaught exception/i, "expected the missing manifest to surface as an exception");
		assert.doesNotMatch(log, /passive name discovery registered/, "registration must not complete without a manifest");
		assert.equal(status, 0, "and the exit code is 0 regardless — so it is not a usable signal");
	});
});

describe("built bundle (not built)", { skip: built ? "the bundle is present" : false }, () => {
	it("is missing, so the artifact checks were skipped", () => {
		// Loud rather than silent: CI builds before testing, so this only fires locally.
		assert.ok(!built);
	});
});
