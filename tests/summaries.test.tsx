import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

// The seam, before any config-loading import.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-summaries-"));
process.env.LH_DATA_DIR = TMP;
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const core = await import("../src/core/summaries.ts");
const S = await import("../src/server/summaries.ts");
const { stores } = await import("../src/server/stores.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { BriefingCard } = await import("../components/today-briefing.tsx");
const { ConceptPlain } = await import("../components/concept-plain.tsx");
const { SessionRow } = await import("../components/sidebar.tsx");
type CompanionInput = import("../src/core/companion.ts").CompanionInput;

const now = new Date(2026, 10, 6, 10, 0);
const at = (daysAgo: number, h = 9) => { const d = new Date(now); d.setDate(d.getDate() - daysAgo); d.setHours(h, 0, 0, 0); return d.getTime(); };
const block = (id: string, daysAgo: number, over = {}) => ({ id, title: `Block ${id}`, course: "DV1", startMs: at(daysAgo), endMs: at(daysAgo) + 7_200_000, durationMin: 120, kind: "study" as const, ...over });
const input = (over: Partial<CompanionInput> = {}): CompanionInput => ({ now, connected: true, stale: false, blocks: [], work: [], studied: [], courses: [], recent: [], ...over });

describe("briefing deadlines name what is due", () => {
	it("a sub-task's date is never stated under its parent's name", () => {
		const day = (d: number) => new Date(2026, 10, d, 12, 0).getTime();
		const sf = input({ now: new Date(2026, 10, 7, 9, 0), work: [
			{ taskId: "p", course: "CG", title: "Project - Part 1", remainingHours: 0, dueAtMs: day(20) },
			{ taskId: "s", course: "CG", title: "Project - Part 1: Implement OBJ parser", remainingHours: 12, dueAtMs: day(17) },
		] });
		const due = core.briefingFacts(sf, 0).filter((f) => f.text.startsWith("Due "));
		assert.equal(due.length, 2);
		const step = due.find((f) => /Tuesday 17 November/.test(f.text))!;
		assert.match(step.text, /Implement OBJ parser \(part of Project . Part 1, CG\)/);
		const hand = due.find((f) => /Friday 20 November/.test(f.text))!;
		assert.match(hand.text, /Project . Part 1 hand-in \(CG\)/);
		assert.ok(!/OBJ/.test(hand.text));
	});
});

describe("briefing inputs", () => {
	it("do not change with the stale flag, the order of blocks, cards due or time logged; they change with the plan", () => {
		const a = input({ blocks: [block("a", 3), block("b", 2)], stale: true });
		const b = input({ blocks: [block("b", 2), block("a", 3)], stale: false });
		assert.equal(core.briefingKey(a, 2), core.briefingKey(b, 2));
		assert.equal(core.briefingKey(a, 2), core.briefingKey(a, 3), "review cards due is not the plan");
		assert.equal(core.briefingKey(a, 0), core.briefingKey(input({ ...a, studied: [{ atMs: at(0, 8), minutes: 60, label: "x" }] }), 0), "minutes logged today");
		assert.notEqual(core.briefingKey(a, 2), core.briefingKey(input({ ...a, now: new Date(2026, 10, 7, 10, 0) }), 2), "a new day");
	});
	it("does not change as time passes through the day or minutes are logged; changes when a block is moved, deleted, added or marked done", () => {
		const today = (over = {}) => block("t", 0, { startMs: new Date(2026, 10, 6, 12, 0).getTime(), endMs: new Date(2026, 10, 6, 13, 0).getTime(), ...over });
		const keyAt = (h: number, m: number, over: Partial<CompanionInput> = {}) => core.briefingKey(input({ now: new Date(2026, 10, 6, h, m), blocks: [today()], ...over }), 0);
		const base = keyAt(11, 0);
		assert.equal(keyAt(11, 30), base, "the clock inside one day");
		assert.equal(keyAt(12, 30), base, "the block started");
		assert.equal(keyAt(13, 30), base, "the block is over");
		assert.equal(keyAt(23, 59), base, "late evening");
		assert.equal(keyAt(13, 30, { studied: [{ atMs: new Date(2026, 10, 6, 12, 30).getTime(), minutes: 30, label: "x" }] }), base, "time logged");
		const w = (h: number) => core.briefingKey(input({ now: new Date(2026, 10, 6, 11, 0), blocks: [today()], work: [{ taskId: "k", course: "DV1", title: "Report", remainingHours: h, daysLeft: 3 }] }), 0);
		assert.equal(w(5), w(4), "hours left follow the logged time");
		const k = (blocks: unknown[]) => core.briefingKey(input({ now: new Date(2026, 10, 6, 11, 0), blocks: blocks as never }), 0);
		assert.notEqual(k([today({ startMs: new Date(2026, 10, 6, 15, 0).getTime(), endMs: new Date(2026, 10, 6, 16, 0).getTime() })]), base, "moved within the day");
		assert.notEqual(k([today({ startMs: new Date(2026, 10, 7, 12, 0).getTime(), endMs: new Date(2026, 10, 7, 13, 0).getTime() })]), base, "moved to another day");
		assert.notEqual(k([]), base, "deleted");
		assert.notEqual(k([today(), today({ id: "u", startMs: new Date(2026, 10, 6, 16, 0).getTime(), endMs: new Date(2026, 10, 6, 17, 0).getTime() })]), base, "added");
		assert.notEqual(k([today({ done: true })]), base, "marked done in StudyFlow");
		const d = (daysLeft: number) => core.briefingKey(input({ now: new Date(2026, 10, 6, 11, 0), blocks: [today()], work: [{ taskId: "k", course: "DV1", title: "Report", remainingHours: 3, daysLeft }] }), 0);
		assert.notEqual(d(3), d(5), "a deadline moved");
		assert.ok(core.briefingFacts(input({ now: new Date(2026, 10, 6, 12, 30), blocks: [today()] }), 0).every((f) => !/under way|upcoming|over/.test(f.text)), "facts never state a time-dependent state");
	});
	it("rejects an answer with a number, date or time that is not a fact, and falls back to a plain sentence", () => {
		const facts = core.briefingFacts(input({ now: new Date(2026, 10, 6, 11, 0), blocks: [block("t", 0, { startMs: new Date(2026, 10, 6, 12, 0).getTime(), endMs: new Date(2026, 10, 6, 13, 0).getTime() })] }), 0);
		assert.equal(core.inventedToken("At 12:00 you have DV1, Friday 6 November.", facts), null);
		assert.equal(core.inventedToken("You have two blocks at 12:00.", facts), "two");
		assert.equal(core.inventedToken("You have a block at 15:30.", facts), "15:30");
		assert.equal(core.inventedToken("Due 17 November.", facts), "17");
		assert.equal(core.inventedToken("You have one block at 12:00 and a count of 1.", facts), null, "12:00 is the start of a 12:00-13:00 fact");
		assert.equal(core.inventedToken("You have two blocks.", [...facts, { text: "Today 14:00-15:00 (planned): study DV1 \"x\"." }]), null, "two Today lines");
		const sf = input({ now: new Date(2026, 10, 7, 9, 0), blocks: [block("p", 0, { title: "Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection", course: "MB", startMs: new Date(2026, 10, 7, 12, 0).getTime(), endMs: new Date(2026, 10, 7, 12, 50).getTime() }), block("q", 0, { title: "Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection", course: "MB", startMs: new Date(2026, 10, 7, 15, 30).getTime(), endMs: new Date(2026, 10, 7, 18, 0).getTime() })], work: [{ taskId: "k", course: "CG", title: "Project - Part 1: Learn: Modern C++17 memory and structures", remainingHours: 4, daysLeft: 0.1 }, { taskId: "m", course: "CG", title: "Project - Part 1: Implement OBJ parser", remainingHours: 12, daysLeft: 10 }] });
		assert.ok(core.briefingFacts(sf, 0).every((f) => !f.text.includes("Deep Work")), "no raw StudyFlow titles in the facts");
		const plain = core.plainBriefing(sf, 0);
		assert.ok(!plain.includes("Deep Work") && !plain.includes("…"), plain);
		assert.match(plain, /^Today you have Paper selection \(Assignment 2, MB\) at 12:00 and 15:30\./);
		assert.ok(core.splitSentences(plain).length <= 3 && /[.]$/.test(plain), plain);
	});
	it("carries the context and the due count in the prompt, and offers review and the nearest exam as buttons", () => {
		const i = input({ blocks: [block("a", 3)], courses: [{ slug: "dv1", title: "Computer Architecture", lessonsDone: 2, lessonsTotal: 8, shaky: ["TLB"], fading: ["cache"], examDate: "2026-11-20" }] });
		const p = core.briefingPrompt([{ text: "CONTEXT-TEXT" }]);
		assert.match(p, /CONTEXT-TEXT/);
		assert.match(p, /FACTS/);
		assert.deepEqual(core.briefingActions(i, 3).map((x) => x.href), ["/review", "/folder/dv1"]);
		assert.deepEqual(core.briefingActions(input(), 0), []);
	});
	it("cleans a model's answer to plain text of at most three sentences", () => {
		assert.equal(core.cleanBriefing("**Today** matters. One. Two. Three. Four."), "Today matters. One. Two.");
		assert.equal(core.cleanBriefing("ok"), null);
		assert.equal(core.cleanBriefing("OpenGL 4.5 is due today. Then more."), "OpenGL 4.5 is due today. Then more.", "a version number is not a sentence end");
		assert.equal(core.cleanBriefing("Use v1.2 of the API, e.g. the new one. Pi is 3.14 here. Last."), "Use v1.2 of the API, e.g. the new one. Pi is 3.14 here. Last.");
		assert.equal(core.cleanBriefing("Start with OpenGL 4.5 pipeline and GLFW.\nThen rest.\nThird.\nFourth."), "Start with OpenGL 4.5 pipeline and GLFW. Then rest. Third.");
	});
	it("the cache key carries the prompt and cleaner version", () => {
		assert.ok(Number.isInteger(core.SUMMARY_VERSION));
		assert.notEqual(core.hashKey([core.SUMMARY_VERSION, "x"]), core.hashKey([core.SUMMARY_VERSION + 1, "x"]));
	});
});

describe("recap parsing", () => {
	it("reads the JSON around a code fence and rejects an answer with no title or line", () => {
		const r = core.parseRecap('```json\n{"title":"TLB: why one walk costs four reads","line":"You saw why a miss costs four reads.","worked":"The page walk.","solid":["walk steps"],"shaky":[],"next":"Try a two-level walk."}\n```');
		assert.equal(r?.title, "TLB: why one walk costs four reads");
		assert.deepEqual(r?.solid, ["walk steps"]);
		assert.equal(core.parseRecap('{"title":"","line":"x"}'), null);
		assert.equal(core.parseRecap("no json"), null);
	});
	it("treats a button's label as a placeholder title and a typed one as not", () => {
		assert.equal(core.isPlaceholderTitle("Concept: translation lookaside buffer"), true);
		assert.equal(core.isPlaceholderTitle("My notes on paging"), false);
	});
});

describe("caching (no regeneration when nothing changed)", () => {
	it("writes the briefing once for one key, again only when the inputs change, and does not retry a failure at once", async () => {
		S.resetSummaryState();
		const before = S.summaryCalls();
		let n = 0;
		const restore = S.setWriter(async () => `Today is for architecture, take ${"abcdef"[n++]}. You missed a block.`);
		const i = input({ blocks: [block("a", 3)] });
		await S.refreshBriefing(now, i);
		await S.refreshBriefing(now, { ...i, stale: true, blocks: [...i.blocks].reverse() });
		assert.equal(S.summaryCalls() - before, 1, "the same inputs cost one call");
		// Read the cache itself: readBriefing starts its own background check from the real companion input (a different key
		// than this test's synthetic one), which is correct in the app and would count as a call here.
		assert.match(S.cachedEntry<{ text: string }>("briefing", "today")?.value.text ?? "", /take a/);
		await S.refreshBriefing(now, input({ blocks: [block("a", 3), block("c", 1)] }));
		assert.equal(S.summaryCalls() - before, 2);
		restore();
		const bad = S.setWriter(async () => { throw new Error("no model"); });
		const other = input({ blocks: [block("z", 2)] });
		await S.refreshBriefing(now, other);
		await S.refreshBriefing(now, other);
		assert.equal(S.summaryCalls() - before, 3, "a failed key is not retried");
		assert.equal(S.cachedEntry<{ plain?: boolean }>("briefing", "today")?.value.plain, true, "a failed model gives the code-written sentence, not a stale claim");
		bad();
	});

	it("one model call per day: time and logged minutes cost nothing; a moved block or a new day costs one; meanwhile no outdated claim is shown", async () => {
		S.resetSummaryState();
		S.resetBriefingThrottle();
		const before = S.summaryCalls();
		const restore = S.setWriter(async () => "Today you have a block at 12:00. Nothing else is due.");
		const blk = (h: number) => block("t", 0, { startMs: new Date(2026, 10, 6, h, 0).getTime(), endMs: new Date(2026, 10, 6, h + 1, 0).getTime() });
		const morning = new Date(2026, 10, 6, 8, 0);
		await S.refreshBriefing(morning, input({ now: morning, blocks: [blk(12)] }));
		for (const h of [9, 12, 13, 18, 23]) {
			const n = new Date(2026, 10, 6, h, 30);
			await S.refreshBriefing(n, input({ now: n, blocks: [blk(12)], studied: [{ atMs: n.getTime(), minutes: 25, label: "x" }] }));
		}
		assert.equal(S.summaryCalls() - before, 1, "a whole day of time and logging is one call");
		assert.equal(S.briefingCallsToday(morning), 1);
		// The plan changes in StudyFlow: the old sentence is not shown; the code-written plan stands in until the new text is ready.
		const gate = S.setWriter(() => new Promise(() => undefined));
		const noon = new Date(2026, 10, 6, 11, 0);
		void S.refreshBriefing(noon, input({ now: noon, blocks: [blk(15)] }));
		await new Promise((r) => setImmediate(r));
		const shown = S.readBriefing(noon);
		assert.equal(shown.outdated, true);
		assert.equal(shown.briefing?.plain, true);
		assert.match(shown.briefing?.text ?? "", /15:00/);
		assert.doesNotMatch(shown.briefing?.text ?? "", /12:00/);
		gate();
		restore();
		// Next morning: yesterday's text is never shown as today's.
		const next = new Date(2026, 10, 7, 8, 0);
		assert.equal(S.readBriefing(next).briefing, null);
		S.resetSummaryState();
		S.resetBriefingThrottle();
	});

	it("reading never waits on the model: the cached text comes back at once", () => {
		S.resetSummaryState();
		const restore = S.setWriter(() => new Promise(() => undefined)); // never answers
		const t = Date.now();
		S.readBriefing(now);
		assert.ok(Date.now() - t < 500);
		restore();
		S.resetSummaryState();
	});

	it("recaps a session once per transcript, retitles it, and leaves a title the learner typed", async () => {
		S.resetSummaryState();
		const calls0 = S.summaryCalls();
		const reply = '{"title":"TLB: why one walk costs four reads","line":"You saw why a miss costs four reads.","worked":"The page walk.","solid":["the walk"],"shaky":["huge pages"],"next":"Do a two-level walk."}';
		const restore = S.setWriter(async () => reply);
		const chat = stores.chatStore.createChat("Concept: translation lookaside buffer");
		stores.chatStore.saveMessages(chat.id, [newUserMessage("teach me the TLB")]);
		assert.equal(S.recappable(chat.id), false, "one learner message is an opening, not a session");
		stores.chatStore.saveMessages(chat.id, [newUserMessage("teach me the TLB"), newUserMessage("so a miss walks the table?")]);
		assert.equal(S.recappable(chat.id), true);
		await S.writeRecap(chat.id);
		await S.writeRecap(chat.id);
		assert.equal(S.summaryCalls() - calls0, 1, "unchanged transcript: no second call");
		assert.equal(stores.chatStore.getChat(chat.id)?.title, "TLB: why one walk costs four reads");
		assert.equal(S.recapLines()[chat.id], "You saw why a miss costs four reads.");
		assert.equal(S.readRecap(chat.id).stale, false);
		// the learner renames it; a later recap leaves their title alone
		stores.chatStore.renameChat(chat.id, "my TLB notes");
		stores.chatStore.saveMessages(chat.id, [newUserMessage("teach me the TLB"), newUserMessage("so a miss walks the table?"), newUserMessage("and huge pages?")]);
		assert.equal(S.readRecap(chat.id, Date.now() + 10 * 60_000).stale, true);
		await S.writeRecap(chat.id);
		assert.equal(S.summaryCalls() - calls0, 2);
		assert.equal(stores.chatStore.getChat(chat.id)?.title, "my TLB notes");
		restore();
	});

	it("settles the title: a later recap does not rename it while the subject is the same, and a new lesson does", async () => {
		S.resetSummaryState();
		let n = 0;
		const restore = S.setWriter(async () => `{"title":"Title ${++n}","line":"l","worked":"w","solid":[],"shaky":[],"next":"n"}`);
		const chat = stores.chatStore.createChat("Concept: tlb");
		const us = (k: number) => Array.from({ length: k }, (_, i) => newUserMessage(`turn ${i}`));
		stores.chatStore.saveMessages(chat.id, us(2));
		await S.writeRecap(chat.id);
		assert.equal(stores.chatStore.getChat(chat.id)?.title, "Title 1");
		stores.chatStore.saveMessages(chat.id, us(3));
		await S.writeRecap(chat.id);
		assert.equal(stores.chatStore.getChat(chat.id)?.title, "Title 1", "same subject: title stays");
		stores.chatStore.patchChat(chat.id, { atLesson: undefined, lesson: "l2" } as never);
		stores.chatStore.saveMessages(chat.id, us(4));
		await S.writeRecap(chat.id);
		assert.equal(stores.chatStore.getChat(chat.id)?.title, "Title 3", "new lesson: retitled");
		restore();
	});

	it("never recaps a companion chat", () => {
		const c = stores.chatStore.createChat("Today", "companion");
		stores.chatStore.saveMessages(c.id, [newUserMessage("a"), newUserMessage("b"), newUserMessage("c")]);
		assert.equal(S.recappable(c.id), false);
	});
});

describe("surfaces", () => {
	it("the briefing shows its words, the talk button and at most one more", () => {
		const html = renderToStaticMarkup(<BriefingCard briefing={{ text: "You missed one block. Review is due.", actions: [{ label: "Review 3", href: "/review" }, { label: "Algebra", href: "/folder/a" }] }} onTalk={() => {}} onGo={() => {}} />);
		assert.match(html, /You missed one block\./);
		assert.match(html, /Talk it through/);
		assert.match(html, /Review 3/);
		assert.doesNotMatch(html, /Algebra/);
	});
	it("the session row carries the one-line recap beside the time, and not while it works", () => {
		const chat = { id: "c1", title: "TLB: why one walk costs four reads", kind: "teach", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z", messageCount: 4, phase: "probe", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false, recap: "You saw why a miss costs four reads." } as never;
		assert.match(renderToStaticMarkup(<SessionRow chat={chat} active={false} onOpen={() => {}} />), /session-recap[^>]*> · You saw why a miss costs four reads\./);
		assert.doesNotMatch(renderToStaticMarkup(<SessionRow chat={{ ...(chat as object), busy: true } as never} active={false} onOpen={() => {}} />), /session-recap/);
	});
	it("the concept panel's top line replaces the generic account when there is one", () => {
		const c = { name: "TLB", state: "learning", links: [], docs: [] } as never;
		const html = renderToStaticMarkup(<ConceptPlain concept={c} definition="A cache of translations." line="A small cache of address translations; the exam asks you to cost a walk with and without it." />);
		assert.match(html, /concept-line[^>]*>A small cache of address translations; the exam/);
		assert.doesNotMatch(html, /A cache of translations\./);
	});
	it("a concept line is cleaned to one sentence and written only from material", () => {
		assert.equal(core.cleanConceptLine("The TLB caches translations. It matters for the exam."), "The TLB caches translations.");
		const p = core.conceptPrompt({ name: "TLB", courses: [{ title: "Arch", examDate: "2026-11-20" }], definitions: ["A cache."], snippets: [], needs: ["page table"], usedFor: [] });
		assert.match(p, /exam 2026-11-20/);
		assert.match(p, /builds on: page table/);
	});
});
