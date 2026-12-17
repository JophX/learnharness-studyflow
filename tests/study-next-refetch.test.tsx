/** Today refetches Study next while StudyFlow's read is on its way, a few times only; the server warm-up is safe to repeat. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { NEXT_MAX_TRIES, shouldRefetchNext } from "../src/core/refetch.ts";
import { prewarmServer } from "../src/server/prewarm.ts";

describe("shouldRefetchNext", () => {
	it("refetches while pending or stale, up to the limit", () => {
		assert.equal(shouldRefetchNext({ pending: true }, 0), true);
		assert.equal(shouldRefetchNext({ stale: true }, NEXT_MAX_TRIES - 1), true);
		assert.equal(shouldRefetchNext({ stale: true }, NEXT_MAX_TRIES), false);
	});
	it("stops when settled or unreadable", () => {
		assert.equal(shouldRefetchNext({ stale: false, pending: false }, 0), false);
		assert.equal(shouldRefetchNext(undefined, 0), false);
	});
	it("the view uses it, clears its timer on unmount and never says nothing-to-do while pending", () => {
		const src = readFileSync(new URL("../components/today-view.tsx", import.meta.url), "utf8");
		assert.match(src, /shouldRefetchNext\(b, tries\)/);
		assert.match(src, /clearTimeout\(nextTimer\.current\)/);
		assert.match(src, /today-next-loading/);
	});
});

describe("server warm-up", () => {
	it("is exported, runs once and is safe to call twice", async () => {
		assert.equal(typeof prewarmServer, "function");
		const a = prewarmServer(0), b = prewarmServer(0);
		assert.equal(a, b);
		await a; await prewarmServer(0);
	});
	it("instrumentation.ts registers it without awaiting", () => {
		const src = readFileSync(new URL("../instrumentation.ts", import.meta.url), "utf8");
		assert.match(src, /void prewarmServer\(\)/);
		assert.match(src, /catch/);
	});
});
