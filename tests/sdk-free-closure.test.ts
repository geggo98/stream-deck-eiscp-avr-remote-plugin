/**
 * The modules that parallel test files import must not reach `@elgato/streamdeck`.
 *
 * Origin: importing the SDK rotates its log files as a module side effect, and
 * parallel test processes race on the rename (`ENOENT … rename
 * logs/stream_deck_pioneer.0.log`). `name-store.ts` and `discovery.ts` imported it
 * only for a logger and one PI sender; the full suite failed in about 4 of 14 runs
 * until both were made SDK-free (CLAUDE.md and docs/agent/important-notes.md, "Adapter layer must not import
 * `@elgato/streamdeck`"). The race is timing-dependent, so no behavioural test can
 * pin the fix; this one reads the import graph instead.
 *
 * Source of the expected value: the CLAUDE.md rule above (also in docs/agent/important-notes.md), a requirement rather than
 * the output of the code under test.
 * Coverage contribution: none (a structural guard).
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SDK = /(?:from|import)\s*\(?\s*["']@elgato\/streamdeck["']/;
// Matches `from "./x.ts"` and `import "./x.ts"`; type-only imports are erased and
// carry no side effect, so they are skipped.
const RELATIVE = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;"']*?from\s+["'](\.[^"']+)["']/g;

/** Every source file reachable from `entry` through relative runtime imports. */
function closure(entry: string): Map<string, string> {
	const seen = new Map<string, string>();
	const todo = [entry];
	while (todo.length) {
		const file = todo.pop()!;
		if (seen.has(file)) continue;
		const text = readFileSync(file, "utf-8");
		seen.set(file, text);
		for (const m of text.matchAll(RELATIVE)) {
			todo.push(resolve(dirname(file), m[1]!.replace(/\.js$/, ".ts")));
		}
	}
	return seen;
}

describe("modules imported by parallel test files stay SDK-free", () => {
	for (const entry of ["src/actions/dedicated/name-store.ts", "src/actions/dedicated/discovery.ts"]) {
		it(`${entry} reaches no SDK import`, () => {
			const files = closure(resolve(ROOT, entry));
			assert.ok(files.size > 5, `import walk found only ${files.size} files; the pattern is broken`);
			const offenders = [...files].filter(([, text]) => SDK.test(text)).map(([f]) => f.slice(ROOT.length + 1));
			assert.deepEqual(offenders, []);
		});
	}

	it("the walk can fail: it sees the SDK in a module that imports it", () => {
		const files = closure(resolve(ROOT, "src/actions/dedicated/discover-message.ts"));
		const offenders = [...files].filter(([, text]) => SDK.test(text));
		assert.ok(offenders.length > 0, "discover-message.ts must reach the SDK, or the guard proves nothing");
	});
});
