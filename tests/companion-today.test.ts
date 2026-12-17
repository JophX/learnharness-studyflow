import test from "node:test";
import assert from "node:assert/strict";
import { companionTools } from "../src/agent/tools/companion.ts";
import { bridgesText, nextText, readingText, readinessText, reviewText, todayTools, type CompanionTodayContext } from "../src/agent/tools/companion-today.ts";
import type { TodayBridge } from "../src/core/link-trust.ts";

const bridges: TodayBridge[] = [{ name: "gradient", state: "shaky", courses: ["ML", "OPT"], via: "", shared: 2 }];
const next = { next: [{ name: "backprop", state: "planned" as const, courses: ["ML"], reasons: ["Lab 2 in 3 days"] }], stale: false, pending: false };
const ctx: CompanionTodayContext = {
	review: () => ({ due: [{ name: "loss", why: "Fading (72% recalled)" }, { name: "gradient" }], later: 3, exams: [{ title: "ML", days: 4 }] }),
	next: async () => next,
	reading: () => [{ title: "Notes", section: "Intro", index: 1, of: 5, at: "2026-11-05T10:00:00.000Z" }],
	bridges: () => bridges,
	readiness: () => [{ course: "ML", solid: 1, learning: 0, shaky: 1, planned: 0 }],
};
const run = async (name: string) => {
	const r = await (todayTools(ctx)[name]!.execute as (id: string, i: unknown) => Promise<{ content: { type: string; text: string }[] }>)("t", {});
	return r.content.map((c) => c.text).join("");
};

test("the tools exist only when the today context is given", () => {
	const base = { calendar: async () => "", course: async () => "", concept: () => "", link: async () => ({ error: "x" }) };
	assert.equal("review_due" in companionTools(base), false);
	assert.deepEqual(["bridges", "readiness", "reading_pickup", "review_due", "study_next"].filter((k) => k in companionTools({ ...base, today: ctx })), ["bridges", "readiness", "reading_pickup", "review_due", "study_next"]);
});

test("review_due gives the page's count, reasons and nearest exam", async () => {
	const out = await run("review_due");
	assert.match(out, /^2 concepts to review \(3 more fade within a week\)\. ML exam in 4 days/);
	assert.match(out, /- loss: Fading \(72% recalled\)/);
	assert.equal(out, reviewText(ctx.review()));
});

test("study_next lists the ideas /api/next returns, with reasons", async () => {
	const out = await run("study_next");
	assert.match(out, /backprop \(planned; ML\): Lab 2 in 3 days/);
	assert.match(nextText({ next: [], stale: false, pending: true }), /not been read yet/);
});

test("reading_pickup, bridges and readiness carry the page's facts", async () => {
	assert.match(await run("reading_pickup"), /Notes: section 2 of 5 \("Intro"\), last read 2026-11-05/);
	assert.match(readingText([]), /No document/);
	const b = await run("bridges");
	assert.equal(bridges.length, 1);
	assert.match(b, /gradient \(shaky\): In ML and OPT/);
	assert.equal(b, bridgesText(bridges));
	assert.match(await run("readiness"), /ML: 1 of 2 solid, 0 learning, 1 shaky, 0 not studied/);
	assert.match(readinessText([]), /No course/);
});
