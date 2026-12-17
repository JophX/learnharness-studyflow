/** E04: the lesson report at lesson end: stored, its bridge outcomes harden memory, and it is the pack's "last time". */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-report-"));
process.env.LH_DATA_DIR = DATA;
const { writeCourse } = await import("../src/store/folders.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { lessonReportTools } = await import("../src/agent/tools/lesson-report.ts");
const { lessonReports } = await import("../src/store/learner.ts");
const { gradeConcept, reviewOf } = await import("../src/store/review.ts");
const { bridgeLog } = await import("../src/store/bridges.ts");
const { sessionContextFor } = await import("../src/server/context-pack.ts");
const { setStudyflowReader } = await import("../src/server/session-brief.ts");

const text = (r: unknown) => (r as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
const report = {
	skills: [{ skill: "l1.k1", evidence: "wrote the step in their own words", held: "solid" }, { skill: "l1.k2", evidence: "guessed", held: "shaky" }],
	misconceptions: [{ said: "bigger steps always converge faster", concept: "learning rate" }],
	interest: "asked twice how this is used in control",
	pace: "steady",
	words: [{ said: "walking down a valley in fog", concept: "gradient descent" }],
	bridges: [{ concept: "eigenvalue", via: "gradient descent", outcome: "success" }, { concept: "stability", via: "learning rate", outcome: "mention" }],
};

describe("lesson_report", () => {
	let slug = "", l1 = "", l2 = "";
	before(async () => {
		slug = writeCourse({ title: "Machine Learning", goal: "exam", hoursPerDay: 1, why: "x", plan: "l1 | Gradient descent | none | 1 | gradient descent | walk | Run: a\nl2 | Backpropagation | l1 | 1 | backpropagation | reuse | Data: b" });
		l1 = chatStore.createChat("gradient descent").id;
		chatStore.setFolder(l1, slug);
		chatStore.patchChat(l1, { lesson: "l1" });
		l2 = chatStore.createChat("backpropagation").id;
		chatStore.setFolder(l2, slug);
		chatStore.patchChat(l2, { lesson: "l2" });
		await gradeConcept("eigenvalue", 3, new Date(Date.now() - 10 * 86_400_000));
		setStudyflowReader(async () => ({ connected: true, ok: true, outbox: 0, courses: [], courseFolders: {}, exams: [], blocks: [], work: [] }));
	});
	after(() => { setStudyflowReader(null); fs.rmSync(DATA, { recursive: true, force: true }); });

	it("stores the report against the session's course and lesson", async () => {
		const tools = lessonReportTools({ chatId: l1, chatStore });
		const out = text(await tools.lesson_report!.execute("c1", report as never));
		assert.match(out, /saved/i);
		const [r] = lessonReports();
		assert.equal(r!.folder, slug);
		assert.equal(r!.lesson, "l1");
		assert.equal(r!.skills.length, 2);
		assert.equal(r!.pace, "steady");
	});
	it("its bridge outcomes harden memory: a use is credited, a mention is only logged", () => {
		assert.deepEqual(bridgeLog().map((b) => `${b.concept}:${b.outcome}:${b.applied}`), ["eigenvalue:success:credit", "stability:mention:none"]);
		assert.equal(bridgeLog()[0]!.chatId, l1);
		assert.equal(reviewOf("stability"), undefined);
	});
	it("refuses a report with no skills (nothing was shown)", async () => {
		const tools = lessonReportTools({ chatId: l1, chatStore });
		const res = (await tools.lesson_report!.execute("c2", { ...report, skills: [] } as never)) as { isError?: boolean };
		assert.equal(res.isError, true);
		assert.equal(lessonReports().length, 1);
	});
	it("the next lesson's pack opens with it as 'Last time'", async () => {
		const ctx = (await sessionContextFor(chatStore.getChat(l2)!, l2, chatStore.listChats()))!;
		assert.match(ctx, /Last time/);
		assert.match(ctx, /l1\.k1 \(solid\)/);
		assert.match(ctx, /bigger steps always converge faster/);
		assert.match(ctx, /steady/);
	});
});
