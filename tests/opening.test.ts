/**
 * U00: the opening. Nothing is taught before the app knows where the learner stands. Pure helpers, the brief's
 * opening lines at a fixed time, the start texts, the doctrine files, and one composed session context.
 * Run through scripts/test-safe.mjs (throwaway LH_DATA_DIR).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { catchUpStartText } from "../src/core/catch-up.ts";
import { LESSON_START_TEXT } from "../src/core/contracts/chat.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { conflictLine, firstContact, hasOpening, heldLine } from "../src/core/first-contact.ts";
import { sessionBrief } from "../src/core/session-brief.ts";
import { purposeDoctrine } from "../src/agent/prompt-segments.ts";
import { sessionContextFor } from "../src/server/context-pack.ts";
import { setStudyflowReader } from "../src/server/session-brief.ts";
import { recordEvidence } from "../src/store/learner.ts";

// Local time on purpose: the formatter counts on the local calendar. Thu 5 Nov 2026.
const NOW = new Date(2026, 10, 5, 13, 0, 0);
const LECTURE = { id: "L1", kind: "lecture" as const, title: "Lecture 1: Intro to OpenGL", date: "2026-11-03" };
const withNext = (date: string) => ({ title: "Lecture 2", date });
const PROMPTS = path.join(import.meta.dirname, "..", "src", "agent", "prompts");
const read = (rel: string) => fs.readFileSync(path.join(PROMPTS, ...rel.split("/")), "utf8");

describe("firstContact (pure)", () => {
	it("fewer than two observations and no earlier session", () => {
		assert.equal(firstContact({ observations: 0, earlierSessions: 0 }), true);
		assert.equal(firstContact({ observations: 1, earlierSessions: 0 }), true);
		assert.equal(firstContact({ observations: 2, earlierSessions: 0 }), false);
		assert.equal(firstContact({ observations: 0, earlierSessions: 1 }), false);
	});
	it("quick questions, check-ins and assessments never get an opening", () => {
		for (const p of ["ask", "checkin", "course-probe", "course-setup"]) assert.equal(hasOpening(p), false, p);
		for (const p of [undefined, "catch-up", "lesson", "preview", "reexam"]) assert.equal(hasOpening(p), true, String(p));
	});
	it("the held line names up to five items with their course, deduplicated", () => {
		assert.equal(heldLine([]), undefined);
		const items = ["a", "b", "c", "d", "e", "f"].map((concept) => ({ concept, course: "Performance Programming" }));
		const line = heldLine([...items, items[0]!])!;
		assert.match(line, /^Held from other courses: a \(Performance Programming\), b/);
		assert.equal(line.split("(Performance Programming)").length - 1, 5);
		assert.doesNotMatch(line, /\bf \(/);
	});
});

describe("the brief's opening lines", () => {
	const brief = (minutes: number, nextDate: string, firstContact = true, held: { concept: string; course: string }[] = []) =>
		sessionBrief({ catchUp: { item: LECTURE, minutes, next: withNext(nextDate) }, opening: { firstContact, held } }, NOW);
	it("a first contact says so and lists what they hold with its course", () => {
		const out = brief(90, "2026-11-10", true, [{ concept: "arrays", course: "Performance Programming" }]);
		assert.match(out, /First contact: yes/);
		assert.match(out, /Held from other courses: arrays \(Performance Programming\)\./);
	});
	it("no first contact, no opening lines at all", () => {
		const out = brief(20, "2026-11-06", false, [{ concept: "arrays", course: "PP" }]);
		assert.doesNotMatch(out, /First contact|Held from|Conflict/);
	});
	it("20 minutes and the next lecture tomorrow gives a Conflict line with both options", () => {
		const out = brief(20, "2026-11-06");
		assert.match(out, /Conflict:/);
		assert.match(out, /\(a\) the big picture/);
		assert.match(out, /\(b\) the specifics/);
		assert.match(out, /take the big picture/);
	});
	it("90 minutes, or the lecture three days away, has none", () => {
		assert.doesNotMatch(brief(90, "2026-11-06"), /Conflict:/);
		assert.doesNotMatch(brief(20, "2026-11-08"), /Conflict:/);
	});
	it("graded work due within 48 hours in a short session is the other conflict", () => {
		const line = conflictLine({ firstContact: true, minutes: 30, now: NOW, due: [{ title: "Assignment 2", date: "2026-11-07" }] })!;
		assert.match(line, /Assignment 2/);
		assert.equal(conflictLine({ firstContact: true, minutes: 30, now: NOW, due: [{ title: "Assignment 2", date: "2026-11-09" }] }), undefined);
	});
	it("a lab or a reading gets the same opening (the general case)", () => {
		const lab = sessionBrief({ catchUp: { item: { id: "x", kind: "lab", title: "Lab 2", date: "" }, minutes: 20 }, opening: { firstContact: true } }, NOW);
		assert.match(lab, /Catch-up \(lab\): Lab 2/);
		assert.match(lab, /First contact: yes/);
	});
});

describe("the start texts", () => {
	it("neither says to start right away or forbids a probe", () => {
		for (const text of [LESSON_START_TEXT, catchUpStartText({ item: LECTURE, minutes: 20 }, true), catchUpStartText({ item: LECTURE, minutes: 20 }, false)]) {
			assert.doesNotMatch(text, /do not run a probe|right away|start teaching/i);
		}
		assert.match(catchUpStartText({ item: LECTURE, minutes: 20 }, true), /first contact/i);
		assert.doesNotMatch(LESSON_START_TEXT, /find where I stand before|big picture/i); // docs/LESSON_ARCHITECTURE.md 10.3
	});
});

describe("the doctrine files", () => {
	it("the opening is one principle in shared/13-opening.md; the scripted opening doctrine is gone (docs/design/opening-policy.md)", () => {
		assert.equal(purposeDoctrine("opening", {}), undefined);
		assert.equal(fs.existsSync(path.join(PROMPTS, "purposes", "opening.md")), false);
		const text = read("shared/13-opening.md");
		assert.match(text, /Do at once what does not depend on something you don't know/);
		assert.match(text, /Never settle by a guess what one question would settle/);
		for (const move of ["Answer", "Orient", "Find out their level", "Plan", "Teach"]) assert.match(text, new RegExp(`\\*\\*${move}`), move);
	});
	it("no teaching doctrine says to run no probe or to start at once", () => {
		for (const rel of ["purposes/study.md", "shared/13-opening.md", "teacher/20-teaching.md", "shared/11-teaching-core.md"]) {
			assert.doesNotMatch(read(rel), /do not run a probe|start teaching at once/i, rel);
		}
	});
	it("sources are named once, in the core, with the page or line when it lets them check it; no doctrine forbids page numbers (review A4)", () => {
		// The page-number ban (four files) fought "the slides say X, with where"; one rule replaced both.
		for (const rel of ["purposes/study.md", "shared/13-opening.md", "teacher/20-teaching.md", "shared/11-teaching-core.md"]) {
			assert.doesNotMatch(read(rel), /never cite page or slide numbers/i, rel);
		}
		assert.match(read("shared/11-teaching-core.md"), /Name a source in words they would use; add the page or line when it lets them open or check it/);
	});
});

describe("a composed session context", () => {
	// Unique per run: the evidence this test writes must not leak into a later run's "first contact" check.
	const folder = `cg-opening-test-${process.pid}-${Date.now()}`;
	const record = { id: "c1", title: "Catch-up CG", folder, purpose: "catch-up", kind: "teach", messages: [], catchUp: { item: LECTURE, minutes: 20, next: withNext("2026-11-06") } } as unknown as ChatRecord;
	after(() => setStudyflowReader(null));
	it("a first-contact catch-up's brief says First contact: yes; no separate opening doctrine is composed (12 Nov: one principle, shared/13-opening.md)", async () => {
		setStudyflowReader(async () => ({ ok: false }) as never);
		const ctx = (await sessionContextFor(record, "c1", [], NOW))!;
		assert.match(ctx, /First contact: yes/);
		assert.doesNotMatch(ctx, /The opening: this is a first contact/);
		assert.match(ctx, /Conflict:/);
	});
	it("a folder with an earlier session and evidence gets no opening", async () => {
		setStudyflowReader(async () => ({ ok: false }) as never);
		recordEvidence(folder, "m1.k1", { source: "quiz", item: "q1", correct: true });
		recordEvidence(folder, "m1.k1", { source: "quiz", item: "q2", correct: true });
		const sessions = [{ id: "old", title: "Earlier", folder, messageCount: 12 }];
		const ctx = (await sessionContextFor(record, "c1", sessions as never, NOW)) ?? "";
		assert.doesNotMatch(ctx, /First contact: yes/);
		assert.doesNotMatch(ctx, /The opening: this is a first contact/);
	});
	it("an ask session gets no opening", async () => {
		setStudyflowReader(async () => ({ ok: false }) as never);
		const ctx = (await sessionContextFor({ ...record, folder: "ask-only", purpose: "ask" } as ChatRecord, "c2", [], NOW)) ?? "";
		assert.doesNotMatch(ctx, /First contact: yes/);
	});
});
