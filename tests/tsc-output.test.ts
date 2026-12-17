import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseTscErrors } from "../scripts/lib/tsc-output.mjs";

describe("parseTscErrors", () => {
	it("parses diagnostics and keeps continuation lines", () => {
		const out = parseTscErrors([
			"lib/send-to-user.ts(12,5): error TS2322: Type 'string | undefined' is not assignable to type 'string'.",
			"  Type 'undefined' is not assignable to type 'string'.",
			"lib/practice.ts(40,9): error TS4104: The type 'readonly string[]' is 'readonly'.",
			"",
		].join("\n"));
		assert.equal(out.length, 2);
		assert.deepEqual([out[0]!.file, out[0]!.line, out[0]!.col, out[0]!.code], ["lib/send-to-user.ts", 12, 5, "TS2322"]);
		assert.match(out[0]!.text, /\n  Type 'undefined'/);
		assert.equal(out[1]!.code, "TS4104");
	});
	it("returns nothing for clean output", () => assert.deepEqual(parseTscErrors("\n"), []));
});
