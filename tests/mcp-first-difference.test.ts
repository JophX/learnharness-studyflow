// Guard (7 Nov): an MCP/stream mismatch on a big submit failed with no clue where; the error now names the first differing path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstDifference } from "../src/agent/claude-code/stream.ts";

test("names the first differing path, a missing key, and a type change", () => {
	assert.equal(firstDifference({ plan: { m: [1, 2] } }, { plan: { m: [1, 2] } }), "");
	assert.match(firstDifference({ plan: { m: [1, 2] } }, { plan: { m: [1, 3] } }), /^arguments\.plan\.m\.1: 2 .* vs 3/);
	assert.match(firstDifference({ plan: {} }, { plan: { x: 1 } }), /arguments\.plan\.x: missing in the streamed call/);
	assert.match(firstDifference({ plan: { a: 1 } }, { plan: "{\"a\":1}" }), /arguments\.plan: .*\(object\) vs .*\(string\)/);
});

test("a JSON-string argument the CLI decoded is the same call; any change of content is not", async () => {
	const { sameArguments } = await import("../src/agent/claude-code/stream.ts");
	const plan = { version: 2, modules: [{ id: "m1", title: "Caches" }] };
	assert.equal(sameArguments({ plan: JSON.stringify(plan) }, { plan }), true);
	assert.equal(sameArguments({ plan }, { plan: JSON.stringify(plan) }), true);
	assert.equal(sameArguments({ plan: JSON.stringify({ ...plan, version: 3 }) }, { plan }), false);
	assert.equal(sameArguments({ plan: "not json" }, { plan }), false);
	assert.equal(sameArguments({ plan, extra: 1 }, { plan }), false);
});
