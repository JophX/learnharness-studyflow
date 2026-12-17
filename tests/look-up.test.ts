import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

if (!process.env.LH_DATA_DIR) process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-look-up-"));

const library = await import("../src/store/library.ts");
const { ensureFolder, updateFolderMeta } = await import("../src/store/folders.ts");
const { searchLibrary } = await import("../src/server/library-search.ts");
const { lookUpText, materialsLine, materialsSummary, deliverableNote, deliverableQueries } = await import("../src/server/look-up.ts");
const { companionInput, lookUpFor } = await import("../src/server/companion.ts");
const { companionContext, weekByCourseText } = await import("../src/core/companion.ts");
const { companionTools } = await import("../src/agent/tools/companion.ts");

const slides = (n: number) => Array.from({ length: n }, (_, i) => `# Page ${i + 1}\n\n${i === 3 ? "Assignment 2: scientific papers. Select a paper to review and email me by the 13th." : i === 5 ? "Next lecture: on Friday ROS2 is presented." : `Content of page ${i + 1} about kinematics.`}\n`).join("\n");

const robotics = ensureFolder("Robotics look-up");
const other = ensureFolder("Cooking look-up");
updateFolderMeta(robotics, { studyflowCode: "RB" });
await library.addDocument({ folder: robotics, fileName: "Robotics intro.md", bytes: new TextEncoder().encode(slides(8)) });
await library.addDocument({ folder: other, fileName: "Pasta notes.md", bytes: new TextEncoder().encode("# Pasta\n\nA scientific paper on pasta water: select the salt carefully.\n") });

describe("look_up searches what the app holds before the assistant says it does not know", () => {
	it("finds a course page by meaning-words, with its document and the text, and nothing from another course when scoped", () => {
		const out = lookUpText({ query: "paper selection" }, robotics, { work: [] });
		assert.match(out, /Robotics intro/);
		assert.match(out, /Select a paper to review/);
		assert.doesNotMatch(out, /Pasta/);
		assert.match(lookUpText({ query: "scientific paper" }, undefined, { work: [] }), /Pasta notes/);
	});

	it("scoping a search to a folder leaves the other folders out", () => {
		const all = searchLibrary("scientific paper").hits.map((h) => h.docTitle);
		const mine = searchLibrary("scientific paper", 30, { folder: robotics }).hits.map((h) => h.docTitle);
		assert.ok(all.some((t) => /Pasta/.test(t)));
		assert.ok(mine.length && mine.every((t) => /Robotics/.test(t)));
	});

	it("adds earlier sessions and StudyFlow titles, and says where each came from", () => {
		const out = lookUpText({ query: "assignment paper" }, robotics, { work: [{ taskId: "t1", course: "RB", title: "Assignment 2: paper selection", dueAtMs: new Date(2026, 10, 13).getTime(), remainingHours: 15 }, { taskId: "t2", course: "OTHER", title: "Assignment paper", remainingHours: 1 }] }, () => "- 3 Nov: they said they would pick the paper on gait");
		assert.match(out, /From earlier sessions and notes \(.*written by a model.*may be wrong.*\):\n- 3 Nov/);
		assert.match(out, /In StudyFlow \(titles, due dates and planned hours only[^)]*\)[^:]*: Assignment 2: paper selection, due Fri 13 Nov \(in 2 days\), StudyFlow set aside 15h/);
		assert.doesNotMatch(out, /15h to do|still to do/);
		assert.doesNotMatch(out, /OTHER|Assignment paper,/);
	});

	it("reads one page whole, by title and page", () => {
		const out = lookUpText({ doc: "Robotics intro", page: 1 }, robotics);
		assert.match(out, /"Robotics intro/);
		assert.ok(/Select a paper|Content of page/.test(out));
		assert.match(lookUpText({ doc: "no such document" }, robotics), /No document matches/);
	});

	it("when nothing is found it says what was looked in, so 'I could not find it' is honest", () => {
		const out = lookUpText({ query: "zyxwv qplum" }, robotics, { work: [] }, () => "");
		assert.match(out, /^Nothing found/);
		assert.match(out, /Robotics intro/);
		assert.match(out, /earlier sessions and notes, StudyFlow's task titles/);
	});

	it("no query lists the documents", () => {
		assert.match(lookUpText({}, robotics), /1 documents in Robotics look-up:\n- Robotics intro/);
	});

	it("the course's context and course_info say that material exists and can be searched", () => {
		assert.match(materialsSummary(robotics), /^1 documents: .*search them with look_up/);
		assert.match(materialsLine(robotics), /^Materials in this course's folder: 1 documents/);
		assert.equal(materialsLine(ensureFolder("Empty look-up")), "");
	});

	it("an unknown course is an error that lists the courses", async () => {
		await assert.rejects(lookUpFor({ query: "x", course: "no such course zzz" }), /No course matches/);
	});

	it("the tool exists for the companion only when the look-up is wired, with a description that says when to use it", async () => {
		const base = { calendar: async () => "", course: async () => "", concept: () => "", link: async () => ({ markdown: "" }) };
		assert.ok(!("look_up" in companionTools(base)));
		const t = companionTools({ ...base, lookup: async (a) => `got ${a.query}` })["look_up"]!;
		assert.match(t.description, /before you say you cannot see, do not know or cannot remember/);
		assert.doesNotMatch(t.description, /paper selection/i);
	});
});

describe("the companion sees the past week, not only today", () => {
	const now = new Date(2026, 10, 10, 10, 0);
	const day = (n: number, h: number) => { const d = new Date(now); d.setDate(d.getDate() + n); d.setHours(h, 0, 0, 0); return d.getTime(); };
	const sf = (id: string, n: number, over = {}) => ({ id, title: `Deep Work ${id}`, course: "RB", startMs: day(n, 9), endMs: day(n, 10), durationMin: 60, kind: "study" as const, isPast: n < 0, isActive: false, ...over });
	const src = (past: unknown) => ({
		range: async () => ({ blocks: [sf("today", 0)] as never, stale: false, connected: true }),
		work: () => [],
		past: async () => past as never,
	});

	it("merges the earlier days into the input and summarises them per course, naming blocks not ticked", async () => {
		const input = await companionInput(now, src([sf("a", -6), sf("b", -5, { done: true }), sf("c", -2)]));
		assert.deepEqual(input.blocks.map((b) => b.id).sort(), ["a", "b", "c", "today"]);
		const text = weekByCourseText({ ...input, courseName: () => "Robotics" });
		assert.match(text, /Robotics: 3 blocks planned \(3h\), 1 ticked, 2 not ticked/);
		assert.match(text, /the learner's account|learner may not have made/i);
		const ctx = companionContext(input);
		assert.match(ctx, /Last 7 days by course/);
		assert.match(ctx, /MISSED \(not ticked\)|MISSED/);
	});

	it("when the earlier days could not be read it says they are unknown, never that nothing was planned", async () => {
		const input = await companionInput(now, src(null));
		const ctx = companionContext(input);
		assert.match(ctx, /unknown/i);
		assert.match(ctx, /calendar_range/);
		assert.doesNotMatch(ctx, /No study blocks were planned in this range/);
	});
});

// The live miss (11 Nov 2026): StudyFlow's "Assignment 2- Scientific papers (10p): Paper selection" was not found because the brief
// lives in lecture slides (not a brief role) and the page never says "selection" or "assignment 2".
const mbSlides = "# Course info\n\nThere are 3 assignments.\n\n# SCIENTIFIC PAPERS (10P)\n\n- Read a scientific paper published in the last years (max 5).\n- The selected paper must be approved by Nov 13\n- Email the teacher the title and link\n\n# Kinematics\n\nContent about wheels.\n";
const mb = ensureFolder("Mobile robotics look-up");
updateFolderMeta(mb, { studyflowCode: "MBX" });
await library.addDocument({ folder: mb, fileName: "Robotics intro.md", bytes: new TextEncoder().encode(mbSlides) });
await library.addDocument({ folder: mb, fileName: "Course evaluation 2024.md", bytes: new TextEncoder().encode("# Feedback\n\nThe scientific papers part was hard.\n") });

describe("an upcoming deliverable's brief is found in the course files whatever the calendar calls it", () => {
	it("the live title and its parts reach the slide page that announces it, with document and page, bounded", () => {
		for (const [title, parent] of [["Paper selection", "Assignment 2- Scientific papers (10p)"], ["Assignment 2- Scientific papers (10p): Paper selection", undefined]] as const) {
			const note = deliverableNote("MBX", title, parent);
			assert.ok(note, `${title}`);
			assert.match(note!, /must be approved by Nov 13/);
			assert.match(note!, /\(Robotics intro\)$/);
			assert.ok(note!.length < 480);
			assert.doesNotMatch(note!, /\n/);
		}
	});
	it("feedback forms are not briefs, and an unknown course or item gives nothing", () => {
		assert.doesNotMatch(deliverableNote("MBX", "scientific papers part") ?? "", /Course evaluation/);
		assert.equal(deliverableNote("NOPE", "Paper selection"), undefined);
		assert.equal(deliverableNote("MBX", "Zebra husbandry"), undefined);
	});
	it("the query variants strip the calendar's decoration and split title parts", () => {
		const q = deliverableQueries("Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection");
		assert.ok(q.some((x) => /^Scientific papers \(10p\)$/i.test(x)));
		assert.ok(q.includes("Paper selection"));
	});
	it("the companion context carries it on this path (companionInput wires deliverableNote)", async () => {
		const input = await companionInput(new Date(2026, 10, 11, 10, 0), { range: async () => ({ connected: true, stale: false, blocks: [] }), work: () => [{ taskId: "T1", course: "MBX", title: "Paper selection", dueAtMs: new Date(2026, 10, 13, 12).getTime() }] } as never);
		const text = companionContext(input);
		assert.match(text, /"Paper selection"[^\n]*the course files say: "[^\n]*approved by Nov 13[^\n]*\(Robotics intro\)/);
	});
});
