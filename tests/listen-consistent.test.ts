/** G-20 (F-D-07): reading aloud is one control with one name. Every ReadAloudButton on the learner's main surfaces says "Listen". */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

test("Today briefing, Review question and answer and question card all use the Listen label", () => {
	for (const f of ["components/today-briefing.tsx", "components/review-view.tsx", "components/question-dock.tsx"]) {
		const s = fs.readFileSync(f, "utf8");
		const labels = [...s.matchAll(/<ReadAloudButton[\s\S]*?\/>/g)].map((m) => m[0]);
		assert.ok(labels.length > 0, f);
		for (const l of labels) assert.match(l, /label="Listen"/, `${f}: ${l.slice(0, 80)}`);
	}
});
