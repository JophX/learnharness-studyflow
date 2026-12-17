/**
 * E02: the context pack in use. Real stores under a throwaway data folder: a course folder, a lesson, 2,000
 * notes on disk. The session context stays within its budget, keeps the open misconception, and mind_search
 * answers for the named concepts only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pack-wiring-"));
process.env.LH_DATA_DIR = DATA;

const { writeCourse, folderContext, plannerContext, getFolder } = await import("../src/store/folders.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { sessionContextFor } = await import("../src/server/context-pack.ts");
const { setStudyflowReader } = await import("../src/server/session-brief.ts");
const { mindTools } = await import("../src/agent/tools/mind.ts");
const { estimateTokens, PACK_BUDGET } = await import("../src/core/context-pack.ts");

const NOTES = path.join(DATA, "mind", "notes.jsonl");
const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

describe("the context pack in a session", () => {
	let chatId = "";
	before(() => {
		const slug = writeCourse({
			title: "Machine Learning", goal: "pass the exam", hoursPerDay: 2, why: "x",
			plan: "l1 | Gradient descent | none | 2 | gradient descent, learning rate | walk downhill | Run: a step size sweep\nl2 | Backpropagation | l1 | 2 | backpropagation, chain rule | reuse gradients | Data: a tiny net",
		});
		fs.mkdirSync(path.dirname(NOTES), { recursive: true });
		const rows: object[] = [
			{ kind: "misconception", said: "a bigger learning rate always trains faster", means: "misses divergence", concepts: "learning rate", topic: "Machine Learning", at: ago(30) },
			{ kind: "analogy", said: "gradient descent is walking down a valley in fog", means: "sound picture", concepts: "gradient descent, learning rate", topic: "Machine Learning", at: ago(3) },
			{ kind: "framing", said: "Poisson counts buses per hour", means: "ok", concepts: "poisson distribution", topic: "Probability", at: ago(40) },
		];
		for (let i = 0; i < 2000; i++) rows.push({ kind: "framing", said: `filler note ${i} about something else entirely, number ${i}`, means: "filler", concepts: `filler concept ${i % 50}`, topic: "Misc", at: ago(i % 90) });
		fs.writeFileSync(NOTES, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
		const chat = chatStore.createChat("gradient descent");
		chatId = chat.id;
		chatStore.setFolder(chatId, slug);
		chatStore.patchChat(chatId, { lesson: "l1", concepts: ["gradient descent", "learning rate"] });
		setStudyflowReader(async () => ({ connected: true, ok: true, outbox: 0, courses: [], courseFolders: {}, exams: [], blocks: [], work: [] }));
	});
	after(() => {
		setStudyflowReader(null);
		fs.rmSync(DATA, { recursive: true, force: true });
	});

	it("the whole session context stays under the lesson budget with 2,000 notes on disk", async () => {
		const record = chatStore.getChat(chatId)!;
		const text = await sessionContextFor(record, chatId, chatStore.listChats());
		assert.ok(text);
		assert.ok(estimateTokens(text) <= PACK_BUDGET.lesson, `${estimateTokens(text)} tokens`);
		assert.match(text, /bigger learning rate always trains faster/, "the open misconception is in");
		assert.match(text, /valley in fog/);
		assert.doesNotMatch(text, /filler note/);
		assert.doesNotMatch(text, /Poisson counts/);
		assert.match(text, /inside the folder "Machine Learning"/);
	});

	it("the folder frame no longer carries the long concept lists", () => {
		const text = folderContext(chatStore.getChat(chatId)!, chatId, chatStore.listChats())!;
		assert.doesNotMatch(text, /Concepts in this course's documents|Where these concepts already live|Due for review/);
	});

	it("the course designer's list of known concepts is capped", async () => {
		const { conceptIndex } = await import("../src/server/learner-model.ts");
		const text = plannerContext(conceptIndex(chatStore.listChats()), "numpy");
		assert.ok(estimateTokens(text) < 1500);
	});

	it("mind_search returns notes on the named concepts, and not the others", async () => {
		const tools = mindTools({ chatId, chatStore });
		const res = (await tools.mind_search!.execute("c1", { concepts: "learning rate" } as never)) as { content: { text: string }[] };
		const out = res.content.map((c) => c.text).join("\n");
		assert.match(out, /valley in fog/);
		assert.match(out, /bigger learning rate/);
		assert.doesNotMatch(out, /Poisson|filler note/);
	});

	it("mind_read answers scoped by default; the full dump is only on request", async () => {
		const tools = mindTools({ chatId, chatStore });
		const text = async (input: object) => ((await tools.mind_read!.execute("c2", input as never)) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
		const scoped = await text({});
		assert.match(scoped, /valley in fog/);
		assert.doesNotMatch(scoped, /filler note/);
		const all = await text({ all: true });
		assert.match(all, /NOTES ON HOW THEY THINK/);
		assert.match(all, /filler note 1999/, "the dump is the old full record (its newest 300 notes)");
		assert.ok(getFolder("machine-learning"));
	});

	it("P9d: a lesson with no runbook gets one pace line from its own graded answers, and no line when they are mixed", async () => {
		const record = chatStore.getChat(chatId)!;
		const answered = (id: string, correct: boolean, n: number) => [
			{ role: "assistant", timestamp: 1_000_000 + n * 60_000, content: [{ type: "toolCall", id, name: "quiz", arguments: { question: "q" } }] },
			{ role: "toolResult", toolCallId: id, toolName: "quiz", isError: false, details: { kind: "quiz", correct, answeredAt: new Date(1_000_000 + n * 60_000 + 9_000).toISOString() } },
		];
		const streak = { ...record, messages: [1, 2, 3].flatMap((n) => answered(`q${n}`, true, n)) } as unknown as typeof record;
		const text = await sessionContextFor(streak, chatId, chatStore.listChats());
		assert.match(text!, /Pace: the last 3 checks were right and quick → fewer checks, bigger steps\./);
		const mixed = { ...record, messages: [answered("q1", true, 1), answered("q2", false, 2), answered("q3", true, 3)].flat() } as unknown as typeof record;
		assert.doesNotMatch((await sessionContextFor(mixed, chatId, chatStore.listChats()))!, /Pace:/);
	});
});
