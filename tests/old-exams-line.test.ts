/** 11 Nov: the teacher gets the companion's material gap as state: one line, once, shared bookkeeping (material-asks). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-oldexams-"));
process.env.LH_DATA_DIR = DATA;
const { ensureFolder, updateFolderMeta } = await import("../src/store/folders.ts");
const { oldExamsLineFor } = await import("../src/server/companion.ts");
const { materialAsked } = await import("../src/store/material-asks.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const NOW = new Date("2026-11-11T12:00:00");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString().slice(0, 10);
const say = (role: string, text: string) => ({ role, content: [{ type: "text", text }] });
const course = (title: string, exam: number) => { const s = ensureFolder(title); updateFolderMeta(s, { studyflowCode: title.toUpperCase(), examDate: day(exam), examSource: "studyflow" }); return s; };

describe("old exams as teacher state", () => {
	it("exam near, none on file, not asked: one line with the course; nothing for an unlinked or exam-less folder", () => {
		const slug = course("Alpha", 10);
		const line = oldExamsLineFor(slug, [say("user", "I am so anxious")], NOW);
		assert.match(line, /Old exams: none on file for Alpha .*ask for them once in this lesson, in a clause, and go on/);
		assert.equal(oldExamsLineFor(undefined, [], NOW), "");
		assert.equal(oldExamsLineFor(ensureFolder("Plain"), [], NOW), "");
	});
	it("a far exam is quiet unless their words mention the exam", () => {
		const slug = course("Beta", 90);
		assert.equal(oldExamsLineFor(slug, [say("user", "what is a cache")], NOW), "");
		assert.match(oldExamsLineFor(slug, [say("user", "I am scared of the exam")], NOW), /Old exams: none on file for Beta/);
	});
	it("once the teacher's last message asks for them, it is marked (the companion's key) and the line stops", () => {
		const slug = course("Gamma", 5);
		const msgs = [say("user", "exam stress"), say("assistant", "Do you have any old exams for it? Either way, let us start.")];
		assert.equal(oldExamsLineFor(slug, msgs, NOW), "");
		assert.ok(materialAsked().includes(`${slug}:none`));
		assert.equal(oldExamsLineFor(slug, [say("user", "exam stress")], NOW), "", "asked before: not again, in any chat");
	});
	it("the companion's earlier ask also silences the teacher", async () => {
		const slug = course("Delta", 5);
		(await import("../src/store/material-asks.ts")).markMaterialAsked(`${slug}:none`);
		assert.equal(oldExamsLineFor(slug, [say("user", "exam")], NOW), "");
	});
});
