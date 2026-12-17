/**
 * Guards (5 Nov): (1) complaints about the app are "feedback", never a misconception or a concept verdict;
 * (2) the real title "CG · Föreläsning" survives the whole /study?purpose=catch-up&itemTitle= path byte for byte.
 * Run through scripts/test-safe.mjs.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-feedback-"));
process.env.LH_DATA_DIR = DATA;

const { mindTools } = await import("../src/agent/tools/mind.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { packNotes } = await import("../src/store/pack-input.ts");
const { conceptIndex } = await import("../src/server/learner-model.ts");
const { readFeedback, moveNotesToFeedback } = await import("../src/store/feedback.ts");
const { catchUpFromParams } = await import("../src/core/catch-up.ts");
const { startCatchUp } = await import("../src/server/catch-up.ts");

const NOTES = path.join(DATA, "mind", "notes.jsonl");
const SAID = "It's just throwing up concepts without having any connection. Why is it referencing pages of the lecture?";
const out = (r: unknown) => (r as { content: { text: string }[] }).content.map((c) => c.text).join("\n");

describe("feedback is not a misconception", () => {
	it("a feedback note goes to feedback.jsonl and never touches a concept", async () => {
		const chat = chatStore.createChat("t");
		const tools = mindTools({ chatId: chat.id, chatStore });
		await tools.mind_note!.execute("c1", { kind: "feedback", said: SAID, means: "Criticises the lesson order.", concepts: "opengl pipeline", topic: "CG", held: "shaky" } as never);
		assert.equal(fs.existsSync(NOTES), false, "nothing in notes.jsonl");
		assert.equal(readFeedback().length, 1);
		assert.equal(packNotes().length, 0);
		assert.equal(conceptIndex([]).has("opengl pipeline"), false);
		assert.doesNotMatch(out(await tools.mind_read!.execute("c2", { all: true } as never)), /throwing up concepts/);
	});

	it("the tool and its description tell misconception (subject) from feedback (app)", () => {
		const t = mindTools({ chatId: "x", chatStore }).mind_note!;
		assert.match(JSON.stringify(t.parameters), /feedback/);
		assert.match(t.description, /feedback, not misconception/);
	});

	it("the repair moves a misfiled note out of notes.jsonl, once", () => {
		fs.mkdirSync(path.dirname(NOTES), { recursive: true });
		fs.writeFileSync(NOTES, [
			{ kind: "misconception", said: SAID, means: "m", concepts: "opengl pipeline", topic: "CG", held: "shaky", at: "2026-11-05T21:27:22.897Z" },
			{ kind: "known", said: "I know C", concepts: "pointers", topic: "C", means: "k", at: "2026-11-05T21:30:00.000Z" },
		].map((n) => JSON.stringify(n)).join("\n") + "\n");
		assert.equal(moveNotesToFeedback(["It's just throwing up concepts"]), 1);
		assert.equal(moveNotesToFeedback(["It's just throwing up concepts"]), 0);
		assert.equal(packNotes().length, 1);
		assert.equal(conceptIndex([]).has("opengl pipeline"), false);
		assert.equal(readFeedback().at(-1)?.said, SAID);
	});
});

describe("the catch-up title keeps its middle dot and its ö", () => {
	const TITLE = "CG · Föreläsning";
	it("survives URL encoding, parsing and the chat title", () => {
		const q = new URLSearchParams({ purpose: "catch-up", kind: "lecture", item: "abc@google.com", itemTitle: TITLE, itemDate: "2026-11-03", course: "CG", minutes: "20", nextTitle: TITLE });
		// as a browser delivers it: percent-encoded UTF-8 in the query string
		const parsed = new URL(`http://localhost/study?${q.toString()}`).searchParams;
		assert.match(q.toString(), /CG\+%C2%B7\+F%C3%B6rel%C3%A4sning/);
		const link = catchUpFromParams(parsed);
		assert.equal(link?.item.title, TITLE);
		assert.equal(link?.next?.title, TITLE);
		const made = startCatchUp(link!, () => {});
		// chat titles use the readable block title with English event words (e9fb1d6): ö-words become English, the middle dot stays
		const TITLE_EN = "CG · Lecture";
		assert.equal(made.title, `Catch-up: ${TITLE_EN}`);
		const stored = fs.readFileSync(path.join(DATA, "chats", `${made.id}.json`), "utf8");
		assert.ok(stored.includes(`Catch-up: ${TITLE_EN}`));
		assert.ok(!stored.includes("�"));
		assert.equal(chatStore.getChat(made.id)?.title, `Catch-up: ${TITLE_EN}`);
	});
});
