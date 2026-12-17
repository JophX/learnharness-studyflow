/**
 * StudyFlow renames a course (name changes, the course CODE stays). Study-app folders follow it:
 * the folder gets the code, then its studyflowCourse and display name change with the rename.
 * Old folders without a code are matched by the old name.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-course-rename-"));

const sf = await import("../src/server/studyflow.ts");
const { ensureFolder, updateFolderMeta, getFolder, listFolders } = await import("../src/store/folders.ts");
const { startMock } = await import("../scripts/mock-studyflow.mjs");

describe("course renames", () => {
	it("applyCourseRenames: an old folder (no code) is found by the old name, gets the code, the new name and title", () => {
		const slug = ensureFolder("MB");
		updateFolderMeta(slug, { studyflowCourse: "MB" });
		const changed = sf.applyCourseRenames([{ courseCode: "MOBROB", from: "MB", to: "MR", atMs: 1000 }]);
		assert.deepEqual(changed, [slug]);
		const f = getFolder(slug)!;
		assert.equal(f.studyflowCourse, "MR");
		assert.equal(f.studyflowCode, "MOBROB");
		assert.equal(f.title, "MR");
		assert.equal(listFolders().filter((x) => x.slug === slug).length, 1, "same folder, no copy");
	});
	it("it is idempotent and a later rename of the same code wins even if an older one is replayed", () => {
		const slug = listFolders().find((f) => f.studyflowCode === "MOBROB")!.slug;
		assert.deepEqual(sf.applyCourseRenames([{ courseCode: "MOBROB", from: "MB", to: "MR", atMs: 1000 }]), []);
		sf.applyCourseRenames([{ courseCode: "MOBROB", from: "MR", to: "MRX", atMs: 3000 }, { courseCode: "MOBROB", from: "MB", to: "MR", atMs: 1000 }]);
		assert.equal(getFolder(slug)!.studyflowCourse, "MRX");
	});
	it("a folder that already has the code follows the rename even when its name no longer matches", () => {
		const slug = ensureFolder("Robotics notes");
		updateFolderMeta(slug, { studyflowCourse: "ROBO", studyflowCode: "ROBCODE" });
		sf.applyCourseRenames([{ courseCode: "ROBCODE", from: "SOMETHING ELSE", to: "RB", atMs: 5 }]);
		assert.equal(getFolder(slug)!.studyflowCourse, "RB");
		assert.equal(getFolder(slug)!.title, "Robotics notes", "a title the learner chose is kept");
	});
	it("a rename that matches no folder changes nothing", () => {
		assert.deepEqual(sf.applyCourseRenames([{ courseCode: "NOPE", from: "ZZ", to: "YY", atMs: 1 }]), []);
	});
	it("the sync reads course_renames_get from StudyFlow and applies it", async () => {
		const slug = ensureFolder("CGX");
		updateFolderMeta(slug, { studyflowCourse: "CGX" });
		const mock = await startMock(0, { scenario: "semester", renames: [{ courseCode: "CGCODE", from: "CGX", to: "CG2", atMs: 9 }] });
		try {
			sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${mock.port}/exec` });
			const changed = await sf.syncCourseRenames();
			assert.deepEqual(changed, [slug]);
			assert.equal(getFolder(slug)!.studyflowCourse, "CG2");
			assert.equal(getFolder(slug)!.title, "CG2");
			assert.ok(mock.received.some((q: Record<string, string>) => q.action === "course_renames_get"));
		} finally { await mock.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("an older StudyFlow without course_renames_get is not an error", async () => {
		const mock = await startMock(0, { scenario: "semester" });
		try {
			sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${mock.port}/exec` });
			assert.deepEqual(await sf.syncCourseRenames(), []);
		} finally { await mock.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("courseFolderMap prefers the folder's code over a name", () => {
		const slug = ensureFolder("Mobile Robotics");
		updateFolderMeta(slug, { studyflowCourse: "OLDNAME", studyflowCode: "MOBROB2" });
		assert.equal(sf.courseFolderMap(["MOBROB2"])["MOBROB2"], slug);
	});
});
