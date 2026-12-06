/**
 * rp_filter reading. Source of the expected values: the kernel documentation of
 * `rp_filter` (0 off, 1 strict, 2 loose; the larger of `conf/all` and
 * `conf/<interface>` applies) and docs/interface-binding-spike-2026-11.md.
 * Coverage contribution: all branches of linux-checks.ts.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { effectiveRpFilter, readRpFilterFromProc, rpFilterWarning } from "../src/adapter/net/linux-checks.ts";

const table = (all: number | undefined, own: number | undefined) => (scope: string) => (scope === "all" ? all : own);

describe("effectiveRpFilter", () => {
	it("is the larger of all and the interface's own value", () => {
		assert.equal(effectiveRpFilter("eth0", table(0, 1)), 1);
		assert.equal(effectiveRpFilter("eth0", table(1, 0)), 1);
		assert.equal(effectiveRpFilter("eth0", table(2, 1)), 2);
	});
	it("uses the one that can be read, and is undefined when none can", () => {
		assert.equal(effectiveRpFilter("eth0", table(undefined, 1)), 1);
		assert.equal(effectiveRpFilter("eth0", table(1, undefined)), 1);
		assert.equal(effectiveRpFilter("eth0", table(undefined, undefined)), undefined);
	});
});

describe("rpFilterWarning", () => {
	it("warns only for strict (1), naming the interface and the fix", () => {
		const w = rpFilterWarning("eth0", table(1, 0));
		assert.match(w ?? "", /eth0/);
		assert.match(w ?? "", /rp_filter to 2/);
		assert.equal(rpFilterWarning("eth0", table(0, 0)), undefined);
		assert.equal(rpFilterWarning("eth0", table(2, 0)), undefined);
		assert.equal(rpFilterWarning("eth0", table(undefined, undefined)), undefined);
	});
});

describe("readRpFilterFromProc", () => {
	it("refuses scopes that could leave the directory, without touching the disk", () => {
		for (const bad of ["../../etc", "a/b", "", "..", ".", "x".repeat(16)]) {
			assert.equal(readRpFilterFromProc(bad), undefined, bad);
		}
	});
	it("is undefined for an interface that does not exist (also on machines without /proc)", () => {
		assert.equal(readRpFilterFromProc("nosuchif0"), undefined);
	});
});
