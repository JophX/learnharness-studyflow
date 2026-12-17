/** 11 Nov: "stop quizzing me" held for one turn only. A standing request is state: stored by change_setting, shown in the State block, and question cards are refused by code. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-standing-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { chatStore } = await import("../src/store/chats.ts");
const { stateInputsFor } = await import("../src/server/state-inputs.ts");
const { sessionState, stateBlock } = await import("../src/core/session-state.ts");
const { memoryTools } = await import("../src/agent/tools/memory.ts");
const { withQuizHold, isDroppedQuestion } = await import("../src/agent/tools/send-to-user.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const call = (args: object) => memoryTools().change_setting!.execute("t", args as never);
const WORDS = "stop quizzing me every single message";

describe("a standing request holds", () => {
	it("nothing stored: no standing line, no hold", () => {
		const c = chatStore.createChat("x");
		const inputs = stateInputsFor(chatStore.getChat(c.id)!, c.id, [], {});
		assert.equal(inputs.standing, undefined);
		assert.ok(!stateBlock(sessionState({ messages: [], nowMs: Date.now(), inputs })).includes("Standing request"));
	});
	it("change_setting keeps their words; the State block shows them every turn and the hold is on", async () => {
		await call({ setting: "quiz_frequency", value: "none", their_words: WORDS });
		await call({ setting: "lesson_length", value: "short", today: true });
		const c = chatStore.createChat("y");
		const inputs = stateInputsFor(chatStore.getChat(c.id)!, c.id, [], {});
		assert.equal(inputs.noQuizzes, true);
		const block = stateBlock(sessionState({ messages: [], nowMs: Date.now(), inputs }));
		assert.match(block, new RegExp(`- Standing request: ${WORDS}, until they lift it`));
		assert.match(block, /- Standing request: Short lessons, until the end of today/);
	});
	it("question cards are refused with a short note, and the run treats it like a dropped card", async () => {
		let ran = 0;
		const card = withQuizHold({ name: "ask_user_question", label: "q", description: "", parameters: {} as never, execute: async () => { ran++; return { content: [], details: null }; } } as never) as { execute: (...a: unknown[]) => Promise<{ content: { text: string }[] }> };
		const r = await card.execute("id", { question: "Which?" });
		assert.equal(ran, 0);
		assert.match(r.content[0]!.text, /Not asked: they asked for no quizzes/);
		assert.ok(isDroppedQuestion(r as never));
	});
	it("lifting it removes the line and the hold", async () => {
		await call({ setting: "quiz_frequency", value: "default" });
		const c = chatStore.createChat("z");
		const inputs = stateInputsFor(chatStore.getChat(c.id)!, c.id, [], {});
		assert.equal(inputs.noQuizzes, undefined);
		assert.ok(!stateBlock(sessionState({ messages: [], nowMs: Date.now(), inputs })).includes(WORDS));
	});
});
