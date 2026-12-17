/**
 * M02: session purposes. A chat created with a purpose composes that purpose's doctrine fragment (through
 * sessionContext, not auto-composed by agent kind), skips the probe so the teacher runs from turn one, and the
 * fragment is overridable like any prompt segment. Run through scripts/test-safe.mjs (throwaway LH_DATA_DIR).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { allSegmentPaths, purposeDoctrine } from "../src/agent/prompt-segments.ts";
import { isValidSegmentPath } from "../src/core/prompt-segments.ts";
import { hasProbeDone } from "../src/core/native-messages.ts";
import { chatAgent } from "../src/core/chat-role.ts";
import { handleChatRequest } from "../src/server/chat-handler.ts";
import { runningTurn } from "../src/server/turn-runs.ts";
import { chatStore } from "../src/store/chats.ts";
import { promptOverrides } from "../src/store/prompt-overrides.ts";
import { POST as createChatRoute } from "../app/api/chats/route.ts";
import { PATHS } from "../config.ts";

process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const made: string[] = [];
async function create(body: object): Promise<string> {
	const res = await createChatRoute(new Request("http://test/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
	const { id } = (await res.json()) as { id: string };
	made.push(id);
	return id;
}
after(() => {
	promptOverrides.deleteOverride("purposes/study.md");
	for (const id of made) fs.rmSync(path.join(PATHS.chats, `${id}.json`), { force: true });
});

describe("purpose on the chat record", () => {
	it("POST with purpose: lesson stores it; the record (not a synthetic probe_done) makes it the teacher's from turn one", async () => {
		const id = await create({ title: "Lesson", purpose: "lesson" });
		const record = chatStore.getChat(id)!;
		assert.equal(record.purpose, "lesson");
		assert.equal(hasProbeDone(record.messages), false);
		assert.equal(record.messages.length, 0);
		assert.equal(chatAgent(record), "teacher");
	});

	it("an unknown purpose is ignored and the chat keeps the normal probe start", async () => {
		const id = await create({ title: "x", purpose: "bogus" });
		const record = chatStore.getChat(id)!;
		assert.equal(record.purpose, undefined);
		assert.equal(record.messages.length, 0);
	});
});

describe("purpose doctrine segments", () => {
	it("study and ask ship as source fragments; the grammar and the segment list know them", () => {
		for (const p of ["study", "ask"]) {
			assert.ok(isValidSegmentPath(`purposes/${p}.md`));
			assert.ok(allSegmentPaths().includes(`purposes/${p}.md`));
			assert.ok(purposeDoctrine(p, {})!.length > 20);
		}
		assert.equal(purposeDoctrine("tutor", {}), undefined, "no fragment shipped yet");
		assert.ok(!isValidSegmentPath("purposes/../x.md"));
	});

	it("an override file is honoured only while its switch is on", () => {
		promptOverrides.writeOverride("purposes/study.md", "OVERRIDDEN STUDY DOCTRINE");
		assert.doesNotMatch(purposeDoctrine("lesson", {})!, /OVERRIDDEN/);
		assert.doesNotMatch(purposeDoctrine("lesson", { "purposes/study.md": false })!, /OVERRIDDEN/);
		assert.equal(purposeDoctrine("lesson", { "purposes/study.md": true }), "OVERRIDDEN STUDY DOCTRINE");
		promptOverrides.deleteOverride("purposes/study.md");
		assert.doesNotMatch(purposeDoctrine("lesson", { "purposes/study.md": true })!, /OVERRIDDEN/);
	});
});

describe("purpose in a turn", () => {
	async function firstTurnPrompt(purpose: string | undefined): Promise<string> {
		const seen: string[] = [];
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
		const streamFn: typeof faux.streamSimple = (model, context, options) => { seen.push(JSON.stringify({ messages: context.messages })); return faux.streamSimple(model, context, options); };
		const engine = { model: faux.getModel(), streamFn };
		const id = await create({ title: "t", purpose });
		chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		const req = new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: id, input: { type: "text", text: "start" } }) });
		const ack = await handleChatRequest(req, (opts) => createTeacherAgent(undefined, { engine, messages: opts.messages, sessionContext: opts.sessionContext }));
		assert.equal(ack.status, 200);
		const handle = runningTurn(id);
		if (handle) await new Response(handle.subscribe()).text();
		assert.equal(seen.length, 1);
		return seen[0]!;
	}

	it("a lesson chat's first turn runs the teacher with the lesson fragment in its prompt", async () => {
		const prompt = await firstTurnPrompt("lesson");
		assert.ok(prompt.includes(JSON.stringify(purposeDoctrine("lesson", {})!).slice(1, 80)), "lesson fragment present");
		assert.doesNotMatch(prompt, /This session is a quick question/i, "ask doctrine absent");
	});

	it("a chat with no purpose gets no purpose fragment", async () => {
		const prompt = await firstTurnPrompt(undefined);
		assert.ok(!prompt.includes(JSON.stringify(purposeDoctrine("lesson", {})!).slice(1, 80)));
	});
});
