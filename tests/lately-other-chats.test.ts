/** 11 Nov: three fresh chats opened with the same words and analogy; the Lately line now shows how the other chats opened. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lately-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { chatStore } = await import("../src/store/chats.ts");
const serverInputs = await import("../src/server/state-inputs.ts");
const { stateInputsFor } = serverInputs;
const { latelyLine, sessionState, stateBlock, analogyIn } = await import("../src/core/session-state.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const asst = (text: string) => ({ id: `a${Math.random()}`, role: "assistant", content: [{ type: "text", text }] });
const text = "Yeah, that name is a bad one, honestly. Think of your Zero Hour bot, which does the same.";

describe("other chats in the Lately line", () => {
	it("analogy heuristic", () => {
		assert.equal(analogyIn(text), "your Zero Hour bot");
		assert.equal(analogyIn("It is like your fridge door, always open."), "your fridge door");
		assert.equal(analogyIn("Imagine a queue at a bakery."), "a queue at a");
		assert.equal(analogyIn("Plain prose."), undefined);
	});
	it("reads the five newest other chats, one getChat each, excluding the current", () => {
		const ids: string[] = [];
		for (let i = 0; i < 7; i++) {
			const c = chatStore.createChat(`c${i}`);
			chatStore.saveMessages(c.id, [{ id: "u", role: "user", content: "hi" }, asst(text)] as never);
			ids.push(c.id);
		}
		const cur = ids[6]!;
		const calls: string[] = [];
		const inputs = stateInputsFor(chatStore.getChat(cur)!, cur, chatStore.listChats(), { getChat: (id) => { calls.push(id); return chatStore.getChat(id); } });
		assert.equal(inputs.otherChats?.length, 5);
		assert.ok(calls.length <= 5 && !calls.includes(cur));
		const block = stateBlock(sessionState({ messages: [], nowMs: Date.now(), inputs }));
		const line = block.split("\n").find((l) => l.startsWith("- Lately"))!;
		assert.match(line, /Yeah, that name is a/);
		assert.match(line, /your Zero Hour bot/);
		assert.ok(line.length <= 352, `${line.length}`);
		assert.doesNotMatch(line, /(should|avoid|never|don't)/i);
		console.log(line);
	});
	it("feeds the guard the last eight assistant openings of the three newest other chats, not only their first", () => {
		const { otherChatLook } = serverInputs;
		const chats = Array.from({ length: 5 }, (_, i) => ({ id: `k${i}`, updatedAt: `2026-11-1${i}` }));
		const messages = (tag: string) => [asst("Opening one here."), ...Array.from({ length: 10 }, (_, i) => asst(`${tag}${i} then more words follow.`))];
		const look = otherChatLook(chats, "none", (id) => ({ messages: messages(id) }));
		assert.equal(look.openings.length, 5);
		assert.equal(look.recent.length, 24);
		assert.ok(look.recent.every((t) => /^k[234]/.test(t)), "only the three newest chats");
		assert.ok(look.recent.some((t) => t.startsWith("k43 ")), "a later turn, not just the first");
		assert.ok(!look.recent.some((t) => t.startsWith("Opening one")), "only the last eight of each");
	});
	it("stays under 350 with a full own part", () => {
		const msgs = Array.from({ length: 6 }, () => asst("Fair enough, that is how most people read it. More."));
		const l = latelyLine(msgs, Array.from({ length: 5 }, () => ({ open: "Yeah, that name is a", analogy: "your Zero Hour bot" })))!;
		assert.ok(l.length <= 350, `${l.length} ${l}`);
		assert.match(l, /other chats opened/);
	});
});
