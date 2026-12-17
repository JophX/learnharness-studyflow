import assert from "node:assert";
import test from "node:test";
import { isInternalPart } from "../src/core/internal-parts.ts";

test("internal rows: thinking and file-search tool calls are hidden from the lesson", () => {
	for (const type of ["reasoning", "tool-grep", "tool-read", "tool-ls", "tool-find", "tool-list_sessions", "tool-list_propositions"]) {
		assert.equal(isInternalPart({ type }), true, type);
	}
});

test("internal rows: lesson content stays visible", () => {
	for (const type of ["text", "step-start", "tool-quiz", "tool-explain", "tool-visual", "tool-demo", "tool-probe_done", "tool-research", "data-plan-block"]) {
		assert.equal(isInternalPart({ type }), false, type);
	}
});
