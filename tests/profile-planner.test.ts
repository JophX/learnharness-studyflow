/** E03: the profile reaches the Opus course-design session and the probe turn, through the real handler (faux engine, pattern of tests/session-brief.test.ts). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-profile-planner-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const { createFauxCore, fauxAssistantMessage, fauxText } = await import("@earendil-works/pi-ai");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { saveProfile } = await import("../src/store/learner.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

async function turnPrompt(planner: boolean): Promise<string> {
	const prompts: string[] = [];
	const faux = createFauxCore({});
	faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
	const streamFn: typeof faux.streamSimple = (model, context, options) => { prompts.push(JSON.stringify(context.messages)); return faux.streamSimple(model, context, options); };
	const engine = { model: faux.getModel(), streamFn };
	const chat = chatStore.createChat(planner ? "design a course" : "probe");
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	if (planner) chatStore.markPlanner(chat.id);
	const req = new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "start" } }) });
	const ack = await handleChatRequest(req, (opts) => createTeacherAgent(undefined, { engine, messages: opts.messages, sessionContext: opts.sessionContext }));
	assert.equal(ack.status, 200);
	const handle = runningTurn(chat.id);
	if (handle) await new Response(handle.subscribe()).text();
	assert.equal(prompts.length, 1);
	return prompts[0]!;
}

describe("the profile in planning", () => {
	it("the course-design session and the first probe both carry the profile", async () => {
		saveProfile("- Likes marsupial trivia.");
		assert.match(await turnPrompt(true), /Who the learner is[\s\S]*marsupial trivia/);
		assert.match(await turnPrompt(false), /Who the learner is[\s\S]*marsupial trivia/);
	});
});
