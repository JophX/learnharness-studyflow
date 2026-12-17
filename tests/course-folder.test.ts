/** 11 Nov: lessons are planned per session, so a StudyFlow-linked course has no static plan and its kind reads "topic"; the companion then saw "No courses yet" and offered no plan keys. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-coursefolder-"));
process.env.LH_DATA_DIR = DATA;
const { isCourseFolder, updateFolderMeta, ensureFolder } = await import("../src/store/folders.ts");
const { companionInput } = await import("../src/server/companion.ts");
const { companionContext } = await import("../src/core/companion.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe("a linked folder is a course for the companion", () => {
	it("isCourseFolder: a plan, or a StudyFlow link", () => {
		assert.equal(isCourseFolder({ kind: "topic" }), false);
		assert.equal(isCourseFolder({ kind: "course" }), true);
		assert.equal(isCourseFolder({ kind: "topic", studyflowCode: "MB" }), true);
	});
	it("its ready plans appear under it in the companion context", async () => {
		const slug = ensureFolder("MB");
		updateFolderMeta(slug, { studyflowCode: "MB", studyflowCourse: "MB" });
		const input = await companionInput(new Date(), { range: async () => ({ blocks: [], stale: false, connected: true }), work: () => [] });
		assert.ok(input.courses.some((c) => c.slug === slug), "the linked folder is a course");
		assert.match(companionContext(input), /MB \[MB\]/);
	});
});
