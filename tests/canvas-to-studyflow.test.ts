import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-c2sf-"));
process.env.LH_DATA_DIR = DATA;
const sfm = await import("../src/server/studyflow.ts");
const { ensureFolder, updateFolderMeta } = await import("../src/store/folders.ts");
const { pushWork, sameWork } = await import("../src/server/course-setup/canvas-to-studyflow.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const item = (what: string, date: string, kind: "exam" | "deadline" = "deadline") => ({ what, date, kind, quote: what });

describe("dates found on a course page go into StudyFlow", () => {
	it("matches the same work by title and day, and two exams on one day", () => {
		assert.ok(sameWork({ title: "Lab 1 hand-in", date: "2099-10-02", kind: "deadline" }, { title: "Lab 1", date: "2099-10-02", kind: "deadline" }));
		assert.ok(!sameWork({ title: "Lab 1", date: "2099-10-02", kind: "deadline" }, { title: "Lab 1", date: "2099-10-03", kind: "deadline" }));
		assert.ok(sameWork({ title: "Tenta", date: "2099-10-02", kind: "exam" }, { title: "Written exam", date: "2099-10-02", kind: "exam" }));
	});

	it("is skipped without a StudyFlow connection and never throws", async () => {
		const f = ensureFolder("Utan koppling");
		const r = await pushWork(f, [item("Lab 1", "2099-10-02")], { existing: async () => [], add: async () => { throw new Error("must not be called"); } });
		assert.equal(r[0]!.status, "skipped");
	});

	it("adds what is missing, skips what StudyFlow has, skips the past and the undated", async () => {
		sfm.saveStudyflowSettings({ execUrl: "http://127.0.0.1:9/exec" });
		const f = ensureFolder("Reglerteknik 2");
		updateFolderMeta(f, { studyflowCode: "RT2", studyflowCourse: "RT2" });
		const added: string[] = [];
		const side = {
			existing: async () => [{ title: "Lab 2", date: "2099-11-01", kind: "deadline" as const }],
			add: async (_c: string, i: { what: string }) => { added.push(i.what); return "ok"; },
		};
		const r = await pushWork(f, [item("Lab 1 hand-in", "2099-10-02"), item("Lab 2", "2099-11-01"), item("Old", "2001-01-01"), item("Vague", ""), item("Lab 1 hand-in", "2099-10-02")], side, "2026-11-09");
		assert.deepEqual(r.map((x) => x.status).sort(), ["added", "already-there", "already-there", "skipped", "skipped"]);
		assert.deepEqual(added, ["Lab 1 hand-in"], "the same item twice is added once");
	});

	it("records a failure on its item", async () => {
		const f = ensureFolder("Reglerteknik 3");
		updateFolderMeta(f, { studyflowCode: "RT3", studyflowCourse: "RT3" });
		const r = await pushWork(f, [item("Lab 1", "2099-10-02")], { existing: async () => [], add: async () => { throw new Error("refused"); } }, "2026-11-09");
		assert.equal(r[0]!.status, "failed");
		assert.match(r[0]!.note ?? "", /refused/);
	});
});

describe("sources that disagree on a date: the newest wins, the conflict is said in one line (F-C-07)", () => {
	it("this year's source beats last year's whatever the order; a tie goes to the page read later", async () => {
		const { newestSources } = await import("../src/server/course-setup/canvas-to-studyflow.ts");
		const old = { what: "Paper approval", date: "2099-11-14", kind: "deadline" as const, quote: "2025: approved by Nov 14" };
		const cur = { what: "Paper approval", date: "2099-11-13", kind: "deadline" as const, quote: "2026: approved by Nov 13" };
		for (const order of [[old, cur], [cur, old]]) {
			const r = newestSources(order);
			assert.deepEqual(r.keep.map((i) => i.date), ["2099-11-13"]);
			assert.equal(r.dropped.length, 1);
			assert.match(r.dropped[0]!.note ?? "", /newer one gives 2099-11-13/);
		}
		const a = item("Lab 2", "2099-10-01"), b = item("Lab 2", "2099-10-02");
		assert.deepEqual(newestSources([a, b]).keep.map((i) => i.date), ["2099-10-02"]);
		assert.equal(newestSources([item("Lab 1", "2099-10-01"), item("Lab 2", "2099-10-02")]).keep.length, 2, "different items both stay");
	});
});
