import assert from "node:assert/strict";
import { test } from "node:test";

import { SETTLED_CHUNK_TOKENS, triggerExtraction } from "../src/server/turn-service.ts";

// A short session (below the chunk budget) never reached the graph: the trigger only fired past the budget
// and a closed lesson was not special. A settled session extracts whatever it taught.
test("a closed lesson's short teaching is extracted, a short open chat is not", () => {
	const prev = process.env.NODE_ENV;
	(process.env as Record<string, string | undefined>).NODE_ENV = "production";
	try {
		const record = { id: "c", messages: [{ role: "assistant", id: "m1", content: [{ type: "text", text: "A vertex is a point." }] }] };
		const run = (chunk: number) => {
			let ran = 0;
			const extraction = { runExtraction: async () => { ran++; return undefined; } } as never;
			const deps = { chatStore: { getChat: () => record }, graphStore: { readCoverage: () => [] } } as never;
			triggerExtraction(deps, extraction, "c", chunk);
			return ran;
		};
		assert.equal(run(2000), 0, "open short chat waits for the budget");
		assert.equal(run(SETTLED_CHUNK_TOKENS), 1, "settled short chat extracts");
	} finally {
		(process.env as Record<string, string | undefined>).NODE_ENV = prev;
	}
});
