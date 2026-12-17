/**
 * M09: the folder context carries the course's stored assessment. An old record's folder-entry pair stays out of the model's view.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-entry-"));
process.env.LH_DATA_DIR = DATA;
const { hasProbeDone, toLlmMessages, newUserMessage } = await import("../src/core/native-messages.ts");
const { legacyFolderEntryMessages } = await import("./fixtures/legacy-folder-entry.ts");
const { writeCourse, folderContext, courseAssessment } = await import("../src/store/folders.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { setStudyflowReader } = await import("../src/server/session-brief.ts");

const PLAN = "l1 | Gradient descent | none | 1 | gradient descent, learning rate | walk | Run: a\nl2 | Backpropagation | l1 | 1 | backpropagation, chain rule | reuse | Data: b";

describe("an old record's folder-entry pair (no chat is born with one since 12 Nov)", () => {
	it("still reads as past the probe, but the model never sees it: no marker tells the teacher how to open", () => {
		const old = [...legacyFolderEntryMessages("Machine Learning"), newUserMessage("hi")];
		assert.equal(hasProbeDone(old), true);
		const wire = toLlmMessages(old as never);
		assert.equal(wire.length, 1);
		assert.doesNotMatch(JSON.stringify(wire), /no probe|probe_done/);
	});
});

describe("the stored assessment and the prerequisites", () => {
	let slug = "", fresh = "", known = "", noAssessment = "";
	before(() => {
		const design = chatStore.createChat("design the course");
		chatStore.markPlanner(design.id);
		chatStore.saveMessages(design.id, [{
			id: "m1", role: "assistant", timestamp: 1, api: "faux", provider: "p", model: "m", stopReason: "toolUse", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "toolCall", id: "t1", name: "probe_done", arguments: { assessment: { summary: "Solid calculus, never met optimisation.", strands: [{ strand: "partial derivatives", assessment: "can compute, shaky on the gradient as a vector" }] } } }],
		}] as never);
		slug = writeCourse({ title: "Machine Learning", goal: "pass", hoursPerDay: 1, why: "x", plan: PLAN, designChatId: design.id });
		fresh = chatStore.createChat("l2").id;
		chatStore.setFolder(fresh, slug);
		chatStore.patchChat(fresh, { lesson: "l2" });
		known = chatStore.createChat("l1").id;
		chatStore.setFolder(known, slug);
		chatStore.patchChat(known, { lesson: "l1" });
		noAssessment = writeCourse({ title: "Notes", goal: "g", hoursPerDay: 1, why: "x", plan: "n1 | One | none | 1 | one | t | Run: a" });
		fs.mkdirSync(path.join(DATA, "mind"), { recursive: true });
		fs.writeFileSync(path.join(DATA, "mind", "notes.jsonl"), JSON.stringify({ kind: "analogy", said: "walking down a valley", means: "ok", concepts: "gradient descent", topic: "ML", at: new Date().toISOString() }) + "\n");
		setStudyflowReader(async () => ({ connected: true, ok: true, outbox: 0, courses: [], courseFolders: {}, exams: [], blocks: [], work: [] }));
	});
	after(() => { setStudyflowReader(null); fs.rmSync(DATA, { recursive: true, force: true }); });

	it("finds the assessment the course was designed from", () => {
		const a = courseAssessment(slug)!;
		assert.match(a.summary ?? "", /never met optimisation/);
		assert.equal(courseAssessment(noAssessment), undefined);
	});
	it("the folder context carries it, and says where it came from", () => {
		const text = folderContext(chatStore.getChat(fresh)!, fresh, chatStore.listChats())!;
		assert.match(text, /Assessment/);
		assert.match(text, /never met optimisation/);
		assert.match(text, /partial derivatives/);
	});
	it("the folder frame never overrides the opening policy: no 'do not test them first', no 'already known to you'", () => {
		for (const hasRunbook of [false, true]) {
			const text = folderContext(chatStore.getChat(fresh)!, fresh, chatStore.listChats(), hasRunbook)!;
			assert.doesNotMatch(text, /do not test them|already known to you|override anything earlier about probing/i);
			// What still holds stays.
			assert.match(text, /session_concepts/);
			assert.match(text, /Never ask them to approve a plan/);
			if (hasRunbook) assert.match(text, /do not call `course_mark` or `plan_init`/);
		}
	});
});
