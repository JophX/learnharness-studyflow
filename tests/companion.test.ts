import test from "node:test";
import assert from "node:assert/strict";
import { appLinkHref, appLinkMarkdown, companionContext, weekSnapshot, describeRange, isAboutMyStudies, isAppLink, isMissed, upcomingDeadlines, type CalBlock, type CompanionInput } from "../src/core/companion.ts";
import { companionContextFor, resolveLink } from "../src/server/companion.ts";
import { composeInstructions, createCompanionAgent } from "../src/agent/teacher-agent.ts";
import { companionTools } from "../src/agent/tools/companion.ts";

const DAY = 86_400_000;
const now = new Date(2026, 10, 6, 10, 0); // Fri 6 Nov 2026
const at = (daysAgo: number, h = 9) => { const d = new Date(now); d.setDate(d.getDate() - daysAgo); d.setHours(h, 0, 0, 0); return d.getTime(); };
const block = (id: string, daysAgo: number, over: Partial<CalBlock> = {}): CalBlock => ({ id, title: `Block ${id}`, course: "DV1", startMs: at(daysAgo), endMs: at(daysAgo) + 2 * 3600_000, durationMin: 120, kind: "study", ...over });
const input = (over: Partial<CompanionInput> = {}): CompanionInput => ({ now, connected: true, stale: false, blocks: [], work: [], studied: [], courses: [], recent: [], ...over });

test("a past study block with nothing logged and no completed work is missed; a logged or done one is not", () => {
	const studied = [{ atMs: at(3), minutes: 90, label: "x", blockId: "b3" }];
	assert.equal(isMissed(block("b1", 4), [], now), true);
	assert.equal(isMissed(block("b2", 4, { done: true }), [], now), false);
	assert.equal(isMissed(block("b3", 3), studied, now), false);
	assert.equal(isMissed(block("b4", -1), [], now), false); // not over yet
	assert.equal(isMissed(block("b5", 4, { kind: "lecture" }), [], now), false);
});

test("the context lists the missed blocks of the past week, the totals, and says what is unknown", () => {
	const text = companionContext(input({ blocks: [block("a", 6), block("b", 5, { done: true }), block("c", 2)] }));
	assert.match(text, /Today is Friday 6 November 2026/);
	assert.match(text, /Planned: 3 study blocks \(6h\)\. Done: 1 \(2h\)\. Missed: 2 \(4h\)/);
	assert.match(text, /Block a[^;\n]*MISSED \[block a\]/);
	assert.match(text, /Block b[^;\n]*done/);
	assert.match(companionContext(input({ connected: false })), /not connected/);
	assert.match(companionContext(input({ stale: true, blocks: [block("a", 1)] })), /last good reading/);
});

test("deadlines and exams come soonest first, and open work known only by days left joins them", () => {
	const exam = block("e", -9, { kind: "exam", title: "Exam" });
	const hand = block("d", -2, { kind: "deadline", title: "Hand-in 2", taskId: "t2" });
	const d = upcomingDeadlines(input({ blocks: [exam, hand], work: [{ taskId: "t2", course: "DV1", title: "Hand-in 2", daysLeft: 2 }, { taskId: "t3", course: "DV2", title: "Lab 5", daysLeft: 5, remainingHours: 3 }] }));
	assert.deepEqual(d.map((x) => x.title), ["Hand-in 2", "Lab 5", "Exam"]);
	assert.deepEqual(d.map((x) => x.daysLeft), [2, 5, 9]);
	assert.match(companionContext(input({ blocks: [exam], work: [] })), /in 9 days\) exam: DV1 "Exam"/);
});

test("describeRange marks each block and refuses a range that is too long", () => {
	const i = input({ blocks: [block("a", 3), block("l", 3, { kind: "lecture", startMs: at(3, 13), endMs: at(3, 15) })] });
	const day = (n: number) => new Date(at(n)).toISOString().slice(0, 10);
	const out = describeRange(i, day(3), day(3));
	assert.match(out, /study \| DV1 \| Block a \| MISSED/);
	assert.match(out, /lecture .*attendance is not tracked/);
	assert.match(describeRange(i, day(30), day(20)), /unknown, not empty/);
	assert.throws(() => describeRange(i, "2026-01-01", "2026-03-01"), /31 days/);
});

test("links are a closed grammar: app pages become buttons, anything else does not", () => {
	assert.equal(isAppLink("/folder/algorithms"), true);
	assert.equal(isAppLink("/study?course=DV1&block=b1"), true);
	assert.equal(isAppLink("/review"), true);
	assert.equal(isAppLink("https://evil.example/folder/x"), false);
	assert.equal(isAppLink("/api/chats"), false);
	const href = appLinkHref({ kind: "catch-up", label: "x", course: "DV1", minutes: 45, block: "b1", item: { id: "b1", kind: "block", title: "Graphs & trees", date: "2026-11-02" } })!;
	assert.ok(isAppLink(href));
	assert.match(href, /^\/study\?purpose=catch-up&kind=block&item=b1&itemTitle=Graphs%20%26%20trees&itemDate=2026-11-02&course=DV1&minutes=45&block=b1$/);
	assert.equal(appLinkMarkdown("Open [it]", "/review"), "[Open it](/review)");
	assert.equal(appLinkHref({ kind: "study", label: "x" }), null);
});

test("the Today box sends questions about their studies to the companion and topics elsewhere", () => {
	for (const q of ["what did I miss this week?", "am I behind for the exam", "what should I study today", "how far behind am I on my deadlines"]) assert.equal(isAboutMyStudies(q), true, q);
	for (const q of ["backpropagation", "how does a cache work", "what is a monad", "dijkstra's algorithm", "cache"]) assert.equal(isAboutMyStudies(q), false, q);
});

test("resolveLink refuses what does not exist and names the fix", () => {
	const i = input({ blocks: [block("a", 3)] });
	const r = resolveLink({ kind: "course", label: "Open", course: "no such course" }, i);
	assert.ok("error" in r && /No course matches/.test(r.error));
	assert.deepEqual(resolveLink({ kind: "review", label: "Review now" }, i), { markdown: "[Review now](/review)" });
	const c = resolveLink({ kind: "concept", label: "x", name: "nothing here" }, i);
	assert.ok("error" in c && /concept_state/.test(c.error));
	assert.ok("error" in resolveLink({ kind: "review", label: " " }, i));
});

test("the server context builds from a fake StudyFlow without waiting", async () => {
	const sf = (b: CalBlock) => ({ ...b, isPast: b.endMs < now.getTime(), isActive: false });
	const text = await companionContextFor(now, { range: async () => ({ blocks: [sf(block("m1", 3))], stale: true, connected: true }), work: () => [] });
	assert.match(text, /MISSED \[block m1\]/);
	assert.match(text, /last good reading/);
});

test("mode wiring: the companion has its own prompt, no teaching base, and read-only tools plus the link", () => {
	const prompt = composeInstructions("companion");
	assert.match(prompt, /study companion/);
	assert.doesNotMatch(prompt, /probe_done|plan_init/);
	const ctx = { calendar: async () => "", course: async () => "", concept: () => "", link: async () => ({ markdown: "[x](/review)" }) };
	assert.deepEqual(Object.keys(companionTools(ctx)).sort(), ["app_link", "calendar_range", "change_setting", "concept_state", "course_info", "memory", "workspace"]);
	const agent = createCompanionAgent(ctx, { sessionContext: "CONTEXT-MARK", engine: { model: { api: "faux", provider: "faux", id: "faux-model", contextWindow: 8192 } as never, streamFn: (async () => { throw new Error("not streamed"); }) as never } });
	assert.match(agent.state.systemPrompt, /CONTEXT-MARK/);
	assert.deepEqual(agent.state.tools.map((t) => t.name).sort(), ["app_link", "calendar_range", "change_setting", "concept_state", "course_info", "memory", "workspace"]);
});

test("a work deadline's stated date comes from its due timestamp and does not move through the day", () => {
	const dueAtMs = new Date(2026, 10, 13, 17, 0).getTime(); // Fri 13 Nov 17:00
	const seen = new Set<string>();
	for (const [h, daysLeft] of [[0, 6.7], [11, 6.2], [23, 5.75]] as const) {
		const d = upcomingDeadlines(input({ now: new Date(2026, 10, 7, h, 30), work: [{ taskId: "t", course: "MB", title: "Paper selection", daysLeft, dueAtMs }] }));
		seen.add(`${d[0]!.when}/${d[0]!.daysLeft}`);
	}
	assert.deepEqual([...seen], ["2026-11-13/6"]);
});

test("Your week: every session starts knowing past blocks as done/MISSED, the next days as planned, and what is due", () => {
	const text = weekSnapshot(input({ blocks: [block("a", 3), block("b", 2, { done: true }), block("c", -2, { title: "Lab prep" }), block("o", 20)], work: [{ taskId: "t", course: "DV2", title: "Lab 5", daysLeft: 4 }] }));
	assert.match(text, /Block a[^;\n]*MISSED/);
	assert.match(text, /Block b[^;\n]*done/);
	assert.match(text, /Lab prep" planned/);
	assert.doesNotMatch(text, /Block o/);
	assert.match(text, /Last 7 days: 1 study blocks done, 1 missed/);
	assert.match(text, /Due next: .*Lab 5/);
	assert.equal(weekSnapshot(input({ connected: false })), "");
});

test("StudyFlow not answering: the context, the week and calendar_range all say so, with when the data was last seen (F-C-05)", async () => {
	const seen = new Date(now.getTime() - 40 * 60_000);
	const hhmm = `${String(seen.getHours()).padStart(2, "0")}:${String(seen.getMinutes()).padStart(2, "0")}`;
	const down = input({ stale: true, down: { lastOkAt: seen.getTime() }, blocks: [block("a", 1)] });
	for (const text of [companionContext(down), weekSnapshot(down)]) {
		assert.match(text, new RegExp(`StudyFlow isn't answering; this is what was last seen at ${hhmm}`));
	}
	const sf = (b: CalBlock) => ({ ...b, isPast: b.endMs < now.getTime(), isActive: false });
	const ctx = await companionContextFor(now, { range: async () => ({ blocks: [sf(block("m1", 3))], stale: true, connected: true, down: { lastOkAt: seen.toISOString() } }), work: () => [] });
	assert.match(ctx, /StudyFlow isn't answering/);
	// a plain refresh under way is not "down"
	assert.doesNotMatch(companionContext(input({ stale: true, blocks: [block("a", 1)] })), /isn't answering/);
});

test("StudyFlow down while the plan read is still fresh: the first reply's context already says so, first (F-F-09)", async () => {
	const sfm = await import("../src/server/studyflow.ts");
	const realFetch = globalThis.fetch;
	type Mem = { cache: { at: number; value: unknown } | null; refreshing: Promise<unknown> | null };
	const mem = (globalThis as typeof globalThis & { __lhStudyflow?: Mem }).__lhStudyflow!;
	sfm.saveStudyflowSettings({ execUrl: "https://script.google.com/macros/s/AKfycbzDOWN/exec" });
	sfm.resetStudyflowReach();
	const fetchedAt = new Date(Date.now() - 60_000).toISOString();
	// read a minute ago: fresh, so nothing would ask StudyFlow again
	mem.cache = { at: Date.now() - 60_000, value: { connected: true, ok: true, fetchedAt, day: sfm.localDay(new Date()), blocks: [], work: [], exams: [], courses: [], courseFolders: {}, outbox: 0 } };
	mem.refreshing = null;
	let asked = 0;
	globalThis.fetch = (async () => { asked++; throw new TypeError("fetch failed"); }) as typeof fetch;
	try {
		const t0 = Date.now();
		const range = await sfm.studyflowRange(new Date(), 6000);
		assert.ok(Date.now() - t0 < 2500, "a dead server is noticed within the short wait");
		assert.ok(asked >= 1, "one cheap look was made");
		assert.deepEqual(range.down, { lastOkAt: fetchedAt });
		const ctx = await companionContextFor(new Date(), { range: async () => range, work: () => [] });
		const lines = ctx.split("\n");
		const head = lines.findIndex((l) => l.startsWith("# What you know"));
		assert.match(lines[head + 1]!, /^StudyFlow isn't answering; this is what was last seen at \d\d:\d\d\. Any answer/);
		assert.doesNotMatch(ctx, /has not been read yet/);
		// the plan section itself carries it too
		const withToday = companionContext(input({ stale: true, down: { lastOkAt: now.getTime() - 3_600_000 }, blocks: [block("t", 0, { startMs: now.getTime() + 3_600_000, endMs: now.getTime() + 7_200_000 })] }));
		assert.match(withToday, /## Today \(StudyFlow isn't answering; [^)]*: say that first\)/);
		// once StudyFlow answers again, the marker goes
		globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, dataEpoch: "1" }), { status: 200 })) as typeof fetch;
		await sfm.studyflowCall("data_epoch", {});
		assert.equal((await sfm.studyflowRange(new Date(), 0)).down, undefined);
	} finally {
		globalThis.fetch = realFetch;
		mem.cache = null;
		sfm.resetStudyflowReach();
		sfm.saveStudyflowSettings({});
	}
});

test("StudyFlow's hours reach the model as time set aside, never as work still to do, with the caveat beside them", () => {
	const text = companionContext(input({ work: [{ taskId: "t9", course: "MB", title: "Assignment 2: paper selection", daysLeft: 3, remainingHours: 15 }] }));
	assert.match(text, /Assignment 2: paper selection"?[^\n]*StudyFlow set aside 15h/);
	assert.doesNotMatch(text, /15h (still )?to do|about 15h/);
	assert.match(text, /Coming up[^\n]*not how big the piece of work is/);
});

test("an upcoming piece of work carries what the course files say it is; without that the context says the purpose is unknown", () => {
	const work = [
		{ taskId: "t1", course: "DV1", title: "Assignment 2 paper", daysLeft: 3, remainingHours: 15 },
		{ taskId: "t2", course: "DV1", title: "Lab 5", daysLeft: 5 },
	];
	const deliverable = (_c: string, title: string) => title === "Assignment 2 paper" ? `"Friday 13 November: deadline for getting the chosen paper approved" (Course PM, page 2)` : undefined;
	const text = companionContext(input({ work, deliverable }));
	assert.match(text, /"Assignment 2 paper"[^\n]*; the course files say: "Friday 13 November: deadline for getting the chosen paper approved" \(Course PM, page 2\)/);
	assert.doesNotMatch(text, /"Lab 5"[^\n]*the course files say/);
	assert.match(text, /what the date is for is not known until look_up reads the brief/);
	// Every item described: the caveat is not needed.
	assert.doesNotMatch(companionContext(input({ work: [work[0]!], deliverable })), /what the date is for is not known/);
	// Bounded: only the first three items are looked up.
	const many = Array.from({ length: 5 }, (_, i) => ({ taskId: `m${i}`, course: "DV1", title: `W${i}`, daysLeft: i + 1 }));
	const calls: string[] = [];
	companionContext(input({ work: many, deliverable: (_c, t) => { calls.push(t); return "x"; } }));
	assert.equal(calls.length, 3);
	// The week snapshot (teacher sessions) carries the excerpt for the first two.
	assert.match(weekSnapshot(input({ work, deliverable })), /"Assignment 2 paper" \(the course files say: "Friday 13 November/);
	// No source of descriptions (the default): the same honest line, no invented description.
	assert.match(companionContext(input({ work })), /what the date is for is not known/);
});

test("a lesson bound to a course carries that course's deadlines with code-computed dates, 45 days out, at most 4 and 400 chars", () => {
	const work = [
		{ taskId: "p", course: "CG", title: "Project Part 1", daysLeft: 30 },
		{ taskId: "q", course: "CG", title: "Quiz", daysLeft: 2 },
		{ taskId: "o", course: "DV2", title: "Other course lab", daysLeft: 1 },
		...Array.from({ length: 6 }, (_, i) => ({ taskId: `x${i}`, course: "CG", title: `Extra item ${i}`, daysLeft: 3 + i })),
	];
	const text = weekSnapshot(input({ work }), "cg");
	const line = text.split("\n").find((l) => l.startsWith("Due in this course:"))!;
	assert.ok(line, text);
	assert.ok(line.length <= 460);
	assert.doesNotMatch(line, /Other course lab/);
	assert.equal(line.split("; ").length <= 4, true);
	// The far one is found when it is inside the 4 nearest; the project sits 30 days out, so check it alone.
	const solo = weekSnapshot(input({ work: [work[0]!, work[2]!] }), "CG");
	assert.match(solo, /Due in this course: Project Part 1 — .*\(in 30 days\)/);
	assert.doesNotMatch(weekSnapshot(input({ work }), undefined), /Due in this course/);
});
