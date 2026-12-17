/** A course StudyFlow names only by its code takes its full name from its own course PM; StudyFlow's title is untouched. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { courseNameFromSections, titleIsOnlyCode } from "../src/core/course-name-infer.ts";
import { shownCourseName } from "../src/core/course-name.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-cname-"));
process.env.LH_DATA_DIR = DATA;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe("the course name from its material", () => {
	it("recognises a title that is only a code", () => {
		assert.ok(titleIsOnlyCode({ title: "MATRIS" }));
		assert.ok(titleIsOnlyCode({ title: "Mb", studyflowCode: "MB" }));
		assert.ok(!titleIsOnlyCode({ title: "Linear Algebra" }));
		assert.ok(!titleIsOnlyCode({ title: "Sleep" }));
	});
	it("reads the name off a course plan's first page", () => {
		const plan = [{ title: "Matrix computation and applications", page: 1, text: "5da003ht26\n\n### Some Teacher\n\n## Contents\n" }, { title: "1 Central topics", page: 2, text: "..." }];
		assert.equal(courseNameFromSections(plan, "MATRIS"), "Matrix computation and applications");
		assert.equal(courseNameFromSections([{ title: "Contents", page: 1, text: "Course name: Matrix Computations\n" }], "MATRIS"), "Matrix Computations");
	});
	it("keeps the code when nothing names the course", () => {
		assert.equal(courseNameFromSections([{ title: "Contents", page: 1, text: "1 Topics" }], "MATRIS"), undefined);
		assert.equal(courseNameFromSections([{ title: "MATRIS", page: 1, text: "x" }], "MATRIS"), undefined);
		assert.equal(courseNameFromSections([{ title: "Course PM", page: 1, text: "x" }], "MATRIS"), undefined);
	});
	it("stores it as the folder's display name, never over StudyFlow's title or an existing name", async () => {
		const { ensureFolder, getFolder } = await import("../src/store/folders.ts");
		const lib = await import("../src/store/library.ts");
		const { inferCourseName } = await import("../src/server/course-name.ts");
		const slug = ensureFolder("MATRIS");
		const fakePm = "# planning\n\n## Matrix computation and applications (page 1)\n\n5da003ht26\n";
		const doc = await lib.addPasted({ folder: slug, title: "planning", text: fakePm } as never).catch(() => null);
		assert.ok(doc, "a pasted course plan");
		const id = (doc as { id: string }).id;
		lib.updateDoc(id, { role: "course_pm" } as never);
		const textFile = path.join(DATA, "library", "text", `${id}.json`);
		fs.writeFileSync(textFile, JSON.stringify({ sections: [{ id: "s1", title: "Matrix computation and applications", page: 1, text: "5da003ht26" }] }));
		assert.equal(inferCourseName(slug), "Matrix computation and applications");
		const f = getFolder(slug)!;
		assert.equal(f.title, "MATRIS");
		assert.equal(shownCourseName(f), "Matrix computation and applications");
		assert.equal(inferCourseName(slug), undefined, "an existing name is kept");
	});
});
