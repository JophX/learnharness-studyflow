import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sortAskWanted } from "../src/core/material-receipt.ts";

const r = (kind: "working" | "failed" | "create-plan" | "nothing") => ({ next: { kind } });

describe("the files box asks to sort only what the pipeline gave up on", () => {
	it("nothing untyped: no ask", () => assert.equal(sortAskWanted(0, [r("nothing")]), false));
	it("not read yet: no ask", () => assert.equal(sortAskWanted(9, null), false));
	it("the pipeline is sorting: the ask is hidden", () => assert.equal(sortAskWanted(9, [r("working")]), false));
	it("the pipeline stopped (it has its own Try again): hidden", () => assert.equal(sortAskWanted(9, [r("failed")]), false));
	it("the pipeline finished and files stay untyped: the ask shows", () => assert.equal(sortAskWanted(9, [r("create-plan")]), true));
	it("no arrival at all: the ask shows", () => assert.equal(sortAskWanted(2, []), true));
});
