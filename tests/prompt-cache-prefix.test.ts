/** Cache order: two turns of one chat differ only in the session context (clock, minutes left), so the Claude Code
 * CLI input must keep a byte-identical system prompt and replay; the context rides last. Offline, faux model. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, type TranscriptContext } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-cache-prefix-"));
const originalEnv = process.env;
fs.mkdirSync(path.join(scratch, "home"));
fs.writeFileSync(path.join(scratch, "auth.json"), "{}");
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	HOME: path.join(scratch, "home"),
	LH_DATA_DIR: path.join(scratch, "data"),
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
};
after(() => {
	process.env = originalEnv;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { toClaudeInput } = await import("../src/agent/claude-code/transcript.ts");

async function firstRequest(sessionContext: string): Promise<TranscriptContext> {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
	const requests: TranscriptContext[] = [];
	const engine: PiEngine = {
		model: faux.getModel(),
		streamFn: (model, context, options) => {
			requests.push(structuredClone(context));
			return faux.streamSimple(model, context, options);
		},
	};
	await createTeacherAgent(undefined, { engine, tools: {}, sessionContext }).prompt("Next question.");
	return requests[0]!;
}

test("a changed clock in the session context leaves the cached prefix byte-identical", async () => {
	const at = (minutes: number) => `Agenda for this session (${minutes} min).\n\nIt is 17:${String(40 - minutes).padStart(2, "0")}.`;
	const a = toClaudeInput((await firstRequest(at(25))).messages);
	const b = toClaudeInput((await firstRequest(at(22))).messages);
	assert.equal(a.systemPrompt, b.systemPrompt);
	assert.deepEqual(a.tools, b.tools);
	assert.ok(a.systemPrompt.length > 10_000 && !a.systemPrompt.includes("Agenda for this session"));
	const last = (i: typeof a) => i.userContent[i.userContent.length - 1] as { text: string };
	assert.match(last(a).text, /25 min/);
	assert.match(last(b).text, /22 min/);
	assert.deepEqual(a.userContent.slice(0, -1), b.userContent.slice(0, -1));
});
