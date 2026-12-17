/**
 * Rule 31: a catch-up is not about lectures only. Anything can be missed: a lecture, seminar, lab, exercise session,
 * study block, reading, piece of work. The link carries `kind`; the brief, the first message, the material ask, the
 * wrap-up and the doctrine all handle each kind. Old lecture/lectureTitle/lectureDate links and records still work.
 * Faux models only (none needed here). Run through scripts/test-safe.mjs.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-catch-items-"));

const core = await import("../src/core/catch-up.ts");
const { sessionBrief } = await import("../src/core/session-brief.ts");
const { purposeDoctrine } = await import("../src/agent/prompt-segments.ts");
const { startCatchUp } = await import("../src/server/catch-up.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { ensureFolder, updateFolderMeta } = await import("../src/store/folders.ts");

const KINDS = ["lecture", "seminar", "lab", "exercise", "block", "reading", "work", "other"] as const;
const LAB = { id: "ev_lab2", kind: "lab" as const, title: "Lab 2: Pipelines", date: "2026-11-03" };
const q = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });

describe("the link contract", () => {
	it("reads kind, item, itemTitle, itemDate, next, nextTitle, nextDate, block, minutes", () => {
		const link = core.catchUpFromParams(q({ course: "CG", kind: "lab", item: "ev_lab2", itemTitle: "Lab 2: Pipelines", itemDate: "2026-11-03", minutes: "30", block: "b7", next: "ev_l6", nextTitle: "Lecture 6", nextDate: "2026-11-06" }));
		assert.deepEqual(link, { course: "CG", item: LAB, minutes: 30, next: { id: "ev_l6", title: "Lecture 6", date: "2026-11-06" }, block: "b7" });
	});
	it("an unknown or missing kind is `other`; a title falls back to the id; no item or no minutes is null", () => {
		assert.equal(core.catchUpFromParams(q({ course: "CG", kind: "party", item: "x", minutes: "20" }))!.item.kind, "other");
		assert.equal(core.catchUpFromParams(q({ course: "CG", item: "x", minutes: "20" }))!.item.kind, "other");
		assert.equal(core.catchUpFromParams(q({ course: "CG", kind: "lab", item: "x", minutes: "20" }))!.item.title, "x");
		assert.equal(core.catchUpFromParams(q({ course: "CG", kind: "lab", minutes: "20" })), null);
		assert.equal(core.catchUpFromParams(q({ course: "CG", kind: "lab", item: "x" })), null);
	});
	it("the old names still work and mean a lecture", () => {
		const link = core.catchUpFromParams(q({ course: "CG", lecture: "ev1", lectureTitle: "Lecture 5", lectureDate: "2026-11-03", minutes: "20", nextLectureTitle: "Lecture 6", nextLectureDate: "2026-11-06" }));
		assert.deepEqual(link, { course: "CG", item: { id: "ev1", kind: "lecture", title: "Lecture 5", date: "2026-11-03" }, minutes: 20, next: { title: "Lecture 6", date: "2026-11-06" } });
		const body = core.parseCatchUp({ course: "CG", lecture: { id: "ev1", title: "Lecture 5", date: "" }, minutes: 20, nextLecture: { title: "L6", date: "" } })!;
		assert.equal(body.item.kind, "lecture");
		assert.equal(body.next?.title, "L6");
	});
	it("a stored record from before still reads", () => {
		const item = core.catchUpItemOf({ lecture: { id: "ev1", title: "Lecture 5", date: "2026-11-03" }, minutes: 20 } as never);
		assert.deepEqual(item, { id: "ev1", kind: "lecture", title: "Lecture 5", date: "2026-11-03" });
	});
});

describe("each kind is handled as itself", () => {
	const withKind = (kind: (typeof KINDS)[number]) => ({ id: "i", kind, title: "T", date: "" });
	it("the brief names the kind, the material and the next item in its own words", () => {
		const out = sessionBrief({ catchUp: { item: LAB, minutes: 30, material: [], next: { title: "Lecture 6", date: "2026-11-06" } } }, new Date(2026, 10, 5));
		assert.match(out, /Catch-up \(lab\): Lab 2: Pipelines \(Tuesday 3 November\), 30 min\./);
		assert.match(out, /no material for this lab/i);
		assert.match(out, /Next: Lecture 6 \(Friday 6 November\)\./);
		assert.doesNotMatch(out, /lecture material|this lecture/i);
		const have = sessionBrief({ catchUp: { item: LAB, minutes: 30, material: ["lab2.pdf"] } }, new Date(2026, 10, 5));
		assert.match(have, /Material for this lab: "lab2\.pdf"/);
	});
	it("the first message asks for what that kind needs, and names no other kind", () => {
		const ask = (k: (typeof KINDS)[number]) => core.catchUpStartText({ item: withKind(k), minutes: 20 }, false);
		assert.match(ask("lab"), /lab (instructions|handout|manual)/i);
		assert.match(ask("lab"), /code|data|results/i);
		assert.match(ask("lecture"), /slides or PDF/i);
		assert.match(ask("reading"), /text|chapter|pages/i);
		assert.match(ask("work"), /assignment|task text|requirements/i);
		assert.match(ask("seminar"), /seminar (questions|readings|handout)|questions|readings/i);
		assert.match(ask("exercise"), /problem sheet|exercises/i);
		assert.match(ask("block"), /planned|what you meant|what the block/i);
		for (const k of KINDS) {
			assert.match(ask(k), /without material/i, `${k}: a way out`);
			if (k !== "lecture") assert.doesNotMatch(ask(k), /the lecture/i, `${k} is not called a lecture`);
		}
		assert.match(core.catchUpStartText({ item: withKind("lab"), minutes: 20 }, true), /lab material named in the session brief/i);
	});
	it("the wrap-up and the timer follow the item, not 'lecture'", () => {
		assert.match(core.catchUpWrapUpText("lab"), /parts of the lab not covered/i);
		assert.match(core.catchUpWrapUpText("work"), /piece of work/i);
		assert.match(core.catchUpWrapUpText("lecture"), /lecture/i);
		assert.equal(core.catchUpTimerTarget({ id: "c", folder: "f" }, { course: "CG", item: LAB, minutes: 30 }).label, "Lab 2: Pipelines");
	});
});

describe("matching material by kind", () => {
	const docs = [
		{ id: "l2", title: "Lecture 2 - Intro" },
		{ id: "lab2", title: "Lab 2 handout" },
		{ id: "lab3", title: "Lab 3 handout" },
		{ id: "lab2fil", title: "x", fileName: "laboration-2.pdf" },
		{ id: "ch4", title: "Chapter 4 - Graphs" },
	];
	it("a lab number takes the lab with that number and not the lecture with it, nor another lab", () => {
		assert.deepEqual(core.matchItemDocs(docs, { id: "i", kind: "lab", title: "Lab 2: Pipelines", date: "" }).map((d) => d.id).sort(), ["lab2", "lab2fil"]);
		assert.deepEqual(core.matchItemDocs(docs, { id: "i", kind: "lecture", title: "Lecture 2: Intro", date: "" }).map((d) => d.id), ["l2"]);
	});
	it("a reading matches its chapter; an item with no number matches by title words", () => {
		assert.deepEqual(core.matchItemDocs(docs, { id: "i", kind: "reading", title: "Chapter 4: Graphs", date: "" }).map((d) => d.id), ["ch4"]);
		assert.deepEqual(core.matchItemDocs([{ id: "z", title: "Notes", text: "All about pipelines and hazards" }], { id: "i", kind: "block", title: "Pipelines and hazards", date: "" }).map((d) => d.id), ["z"]);
	});
});

describe("the doctrine", () => {
	it("has an own section for every kind, and the lecture story is kept", () => {
		const d = purposeDoctrine("catch-up", {})!;
		for (const k of KINDS) assert.match(d, new RegExp(`If it is (a |an )?${k === "other" ? "something else" : k}\\b`, "i"), k);
		assert.match(d, /missed lab/i);
		assert.match(d, /next lecture/i);
		assert.match(d, /earlier lectures?/i);
		assert.doesNotMatch(d, /^# .*lecture the learner missed/im);
		assert.match(d, /not the frame|decides what gets the time/i);
	});
});

describe("the session", () => {
	it("a lab catch-up is stored as an item and starts with the lab's own ask; a legacy record is resumed by id", () => {
		const slug = ensureFolder("HW");
		updateFolderMeta(slug, { studyflowCourse: "HW" });
		const sent: string[] = [];
		const made = startCatchUp({ course: "HW", item: LAB, minutes: 30 }, (s) => void sent.push(JSON.stringify(s)));
		const rec = chatStore.getChat(made.id)!;
		assert.deepEqual(rec.catchUp?.item, LAB);
		assert.match(made.title, /Catch-up: Lab 2/);
		assert.match(sent.join(""), /lab (instructions|handout|manual)/i);
		const again = startCatchUp({ course: "HW", item: { ...LAB, title: "Lab 2 (renamed)" }, minutes: 15 }, () => undefined);
		assert.equal(again.id, made.id);
		assert.equal(again.resumed, true);
		// a record written before the rename: catchUp.lecture
		const old = chatStore.createChat("old");
		chatStore.setFolder(old.id, slug);
		chatStore.patchChat(old.id, { purpose: "catch-up", catchUp: { lecture: { id: "ev_old", title: "Lecture 1", date: "" }, minutes: 20 } as never });
		const resumed = startCatchUp({ course: "HW", item: { id: "ev_old", kind: "lecture", title: "Lecture 1", date: "" }, minutes: 25 }, () => undefined);
		assert.equal(resumed.id, old.id);
		assert.equal(chatStore.getChat(old.id)!.catchUp?.item.kind, "lecture");
		assert.equal(chatStore.getChat(old.id)!.catchUp?.minutes, 25);
	});
});
