/**
 * The claims check (core/claims-check.ts, server/claims-check.ts, pi/ui-stream.ts): the four unsourced claims of the
 * 10-11 Nov replays are the fixtures. The judge is mocked: these tests pin what CODE does with a verdict (which parts are
 * checked, which edits are safe to apply, how the seam is mended, that the learner never sees the draft, that a timeout
 * or a failure delivers the draft unchanged), not what a model would answer.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-claims-"));
process.env.LH_DATA_DIR = DATA;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const core = await import("../src/core/claims-check.ts");
const { applyClaimsEdits, claimsPrompt, claimsSources, opensReply, parseClaimsEdits, splice, visibleParts, withoutLearnerText, changedNote } = core;
const server = await import("../src/server/claims-check.ts");
const { createClaimsGate, judgeDraft, resetClaimsCheck, claimsCheckEnabled } = server;
const { SEND_TO_USER_TOOL } = await import("../src/core/native-messages.ts");

// The source the tutor had (Assignment 2 slides, page 14) and StudyFlow's line, as in chat_mwbalwvf.
const SLIDES = "1. Slides 2026/01 - Robotics intro (lecture slides), page 14, ASSIGNMENT 2\n- Present the paper to the class\n- The selected paper must be approved by Nov 13\n- Send a mail with the title and a link\n- Sign up for a presentation slot in Canvas Calendar";
const STUDYFLOW = "In StudyFlow: Assignment 2- Scientific papers (10p), due 2026-11-13, StudyFlow set aside 0h";
const SOURCES = `${SLIDES}\n${STUDYFLOW}`;

const user = (text: string) => ({ role: "user", content: text, timestamp: 1 });
const asst = (content: unknown[], stopReason = "stop") => ({ role: "assistant", content, stopReason, timestamp: 2 });
const text = (t: string) => ({ type: "text", text: t });
const send = (message: string, id = "s1") => ({ type: "toolCall", id, name: SEND_TO_USER_TOOL, arguments: { message } });
const result = (toolName: string, t: string, id = "r1", isError = false) => ({ role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text: t }], isError, timestamp: 3 });

describe("the four evidence sentences: code applies the judge's edits minimally", () => {
	it("1. a correction opening the reply ('Friday is only the deadline for approval') is cut, the fact stays", () => {
		const draft = "Friday is only the deadline for approval, not for the hand-in. You email the teacher the paper's title with a link.";
		const r = applyClaimsEdits([draft], [{ find: ", not for the hand-in", replace: "", why: "phantom-correction" }, { find: "Friday is only the deadline for approval", replace: "The paper has to be approved by Friday 13 November", why: "opening-correction" }], SOURCES);
		assert.deepEqual(r.rejected, []);
		assert.equal(r.texts[0], "The paper has to be approved by Friday 13 November. You email the teacher the paper's title with a link.");
	});

	it("2. 'I called that a hand-in earlier' (a model-written note, never said here) is dropped as a clause", () => {
		const draft = "The 13th is when the paper has to be approved (I called that a hand-in earlier). After that you sign up for a slot.";
		const r = applyClaimsEdits([draft], [{ find: " (I called that a hand-in earlier)", replace: "", why: "phantom-correction" }], SOURCES);
		assert.equal(r.texts[0], "The 13th is when the paper has to be approved. After that you sign up for a slot.");
	});

	it("3. 'The paper presentation itself comes after approval' (an order no slide gives) is dropped as a sentence", () => {
		const draft = "You pick one recent paper and email it in for approval by 13 November. The paper presentation itself comes after approval. Want to start?";
		const r = applyClaimsEdits([draft], [{ find: "The paper presentation itself comes after approval.", replace: "", why: "unsourced" }], SOURCES);
		assert.equal(r.texts[0], "You pick one recent paper and email it in for approval by 13 November. Want to start?");
	});

	it("4. 'pick a paper by Thursday' gets the source's date; the verdict on StudyFlow's hours goes", () => {
		const draft = "So the missed week costs you one thing that matters right now: you need to pick a paper by Thursday. The planner reserved 15 hours for that, and you don't need anywhere near that. It's a few small decisions.\n\nWant to start?";
		const edits = parseClaimsEdits(JSON.stringify({ edits: [
			{ find: "by Thursday", replace: "by Friday 13 November", why: "unsourced" },
			{ find: "The planner reserved 15 hours for that, and you don't need anywhere near that.", replace: "", why: "unsourced" },
		] }))!;
		const r = applyClaimsEdits([draft], edits, SOURCES);
		assert.deepEqual(r.rejected, []);
		assert.equal(r.texts[0], "So the missed week costs you one thing that matters right now: you need to pick a paper by Friday 13 November. It's a few small decisions.\n\nWant to start?");
	});

	it("4b. the next reply's 'not Thursday as I said', once Thursday was never shown, loses its pointing back", () => {
		const draft = "You also sign up for a slot. The approval date is Friday 13 November, not Thursday as I said. So the job is small.";
		const r = applyClaimsEdits([draft], [{ find: ", not Thursday as I said", replace: "", why: "phantom-correction" }], SOURCES);
		assert.equal(r.texts[0], "You also sign up for a slot. The approval date is Friday 13 November. So the job is small.");
	});
});

describe("code decides which edits are safe", () => {
	it("an edit that brings in a number no source has is skipped", () => {
		const r = applyClaimsEdits(["Pick a paper by Thursday."], [{ find: "by Thursday", replace: "by 12 November", why: "unsourced" }], SOURCES);
		assert.equal(r.texts[0], "Pick a paper by Thursday.");
		assert.match(r.rejected[0]!.reason, /12/);
	});
	it("an edit whose find is not in the draft, or whose replacement is a new passage, is skipped", () => {
		const r = applyClaimsEdits(["Pick a paper soon."], [
			{ find: "by Thursday", replace: "", why: "unsourced" },
			{ find: "soon", replace: "soon, because the course coordinator wants every student to have a chosen paper before the lab week", why: "unsourced" },
		], SOURCES);
		assert.equal(r.texts[0], "Pick a paper soon.");
		assert.equal(r.rejected.length, 2);
	});
	it("a message the edits would empty keeps its draft", () => {
		const r = applyClaimsEdits(["You read chapter 3 already."], [{ find: "You read chapter 3 already.", replace: "", why: "unsourced" }], SOURCES);
		assert.equal(r.texts[0], "You read chapter 3 already.");
		assert.equal(r.applied.length, 0);
	});
	it("whitespace differences in find still match; code blocks and indentation away from the seam are untouched", () => {
		const draft = "Seven boxes.   You need it by Thursday.\n\n```mermaid\nflowchart LR\n    A --> B\n```";
		const r = applyClaimsEdits([draft], [{ find: "You need it\nby Thursday.", replace: "", why: "unsourced" }], SOURCES);
		assert.equal(r.texts[0], "Seven boxes.\n\n```mermaid\nflowchart LR\n    A --> B\n```");
	});
	it("the seam: a cut sentence start capitalises what follows; a cut clause leaves no orphan comma", () => {
		assert.equal(splice("Done. by the way it is due. Go.", 6, 28, ""), "Done. Go.");
		assert.equal(splice("It is due Friday, which is the hand-in, and you email it.", 16, 38, ""), "It is due Friday, and you email it.");
	});
	it("parsing: a fenced or chatty answer is read; anything else is no verdict", () => {
		assert.deepEqual(parseClaimsEdits("```json\n{\"edits\":[]}\n```"), []);
		assert.equal(parseClaimsEdits("I think it is fine."), null);
		assert.equal(parseClaimsEdits("{\"edits\": 3}"), null);
		assert.equal(parseClaimsEdits("{\"edits\":[{\"find\":\"x\",\"why\":\"odd\"}]}")![0]!.why, "unsourced");
	});
});

describe("what the learner sees, and what the judge reads", () => {
	it("plain text and send_to_user are checked; a closing remark after a delivered send, and a failed message, are not", () => {
		assert.deepEqual(visibleParts(asst([{ type: "thinking", thinking: "x" }, text("Hi."), send("Look.")]), []).map((p) => [p.at, p.kind, p.text]), [[1, "text", "Hi."], [2, "send", "Look."]]);
		const before = [user("q"), asst([send("Answer.")], "toolUse"), result(SEND_TO_USER_TOOL, "Message received for display.", "s1")];
		assert.deepEqual(visibleParts(asst([text("I've given you the short version.")]), before), []);
		assert.deepEqual(visibleParts(asst([text("Half")], "error"), []), []);
	});
	it("opensReply: true until something visible was said after the learner's last message", () => {
		assert.equal(opensReply([user("q")]), true);
		assert.equal(opensReply([user("q"), asst([{ type: "toolCall", id: "l", name: "look_up", arguments: {} }], "toolUse"), result("look_up", SLIDES, "l")]), true);
		assert.equal(opensReply([user("q"), asst([send("First.")], "toolUse")]), false);
	});
	it("while streaming the views get the message without its learner-visible words", () => {
		const m = asst([{ type: "thinking", thinking: "t" }, text("Thursday"), send("by Thursday"), { type: "toolCall", id: "q", name: "ask_user_question", arguments: {} }]);
		const w = withoutLearnerText(m) as { content: { type: string; name?: string }[] };
		assert.deepEqual(w.content.map((b) => b.name ?? b.type), ["thinking", "ask_user_question"]);
		assert.equal((m.content as unknown[]).length, 4, "the agent's own message is not touched");
	});
	it("sources: the session context, every lookup (not send_to_user or held drafts), and the visible conversation", () => {
		const before = [user("I missed a week"), asst([{ type: "toolCall", id: "l", name: "look_up", arguments: {} }], "toolUse"), result("look_up", SLIDES, "l"), asst([send("Held draft by Thursday", "s0")], "toolUse"), result(SEND_TO_USER_TOOL, "Not shown", "s0", true)];
		const s = claimsSources(before, STUDYFLOW);
		assert.match(s.context, /set aside 0h/);
		assert.match(s.lookups, /approved by Nov 13/);
		assert.doesNotMatch(s.lookups, /Not shown/);
		assert.match(s.transcript, /LEARNER: I missed a week/);
		assert.doesNotMatch(s.transcript, /Held draft/);
		const p = claimsPrompt({ draft: "D", sources: s, opensReply: true });
		assert.match(p, /it opens the reply/);
	});
	it("the model is told what was shown instead, so it never takes back words the learner did not see", () => {
		assert.match(changedNote([{ find: "by Thursday", replace: "by Friday 13 November", why: "unsourced" }]), /never saw the original words/);
	});
});

describe("the gate (judge mocked)", () => {
	const input = { draft: "Pick a paper by Thursday.", sources: { context: STUDYFLOW, lookups: SLIDES, transcript: "" }, opensReply: true };

	it("a timeout delivers no verdict, fast, and aborts the call", async () => {
		resetClaimsCheck();
		let aborted = false;
		const t0 = Date.now();
		const r = await judgeDraft(input, (_s, _p, signal) => new Promise((resolve) => { signal.addEventListener("abort", () => { aborted = true; resolve("{\"edits\":[]}"); }); }), { timeoutMs: 50 });
		assert.equal(r.edits, null);
		assert.equal(r.why, "timeout");
		assert.ok(Date.now() - t0 < 1000);
		assert.equal(aborted, true);
	});
	it("an error or an unreadable answer is no verdict; a good verdict is cached (one call for the same draft)", async () => {
		resetClaimsCheck();
		assert.equal((await judgeDraft(input, async () => { throw new Error("boom"); })).edits, null);
		assert.equal((await judgeDraft(input, async () => "fine")).edits, null);
		let calls = 0;
		const judge = async () => { calls++; return "{\"edits\":[]}"; };
		await judgeDraft(input, judge);
		await judgeDraft(input, judge);
		assert.equal(calls, 1);
		assert.equal(server.claimsStats().cached, 1);
	});
	it("rewrites the message in place (text and send_to_user) and notes the change in the send_to_user result", async () => {
		resetClaimsCheck();
		let prompt = "";
		const gate = createClaimsGate({ chatId: "c", systemPrompt: () => `stable\n\n<!-- session context: changes every turn -->\n\n${STUDYFLOW}`, judge: async (_s, p) => { prompt = p; return JSON.stringify({ edits: [{ find: "by Thursday", replace: "by Friday 13 November", why: "unsourced" }] }); } })!;
		const msg = asst([send("You need to pick a paper by Thursday.")], "toolUse");
		const all = [user("what now?"), msg];
		await gate.settle(msg as never, all as never);
		assert.equal((msg.content[0] as { arguments: { message: string } }).arguments.message, "You need to pick a paper by Friday 13 November.");
		assert.match(prompt, /set aside 0h/);
		const res = result(SEND_TO_USER_TOOL, "Message received for display.", "s1");
		await gate.settle(res as never, [...all, res] as never);
		assert.equal(res.content.length, 2);
		assert.match(res.content[1]!.text, /by Friday 13 November/);
	});
	it("a failing judge leaves the draft exactly as it was", async () => {
		resetClaimsCheck();
		const gate = createClaimsGate({ chatId: "c", systemPrompt: () => "", judge: async () => { throw new Error("down"); } })!;
		const msg = asst([text("Pick it by Thursday.")]);
		await gate.settle(msg as never, [user("q"), msg] as never);
		assert.equal((msg.content[0] as { text: string }).text, "Pick it by Thursday.");
	});
	it("logs each check's latency and outcome (passed, edited, timed out) to <data>/debug/claims-latency.jsonl", async () => {
		const file = server.CLAIMS_LATENCY_FILE();
		fs.rmSync(file, { force: true });
		const run = async (judge: (s: string, p: string, signal?: AbortSignal) => Promise<string>, timeoutMs?: number) => {
			resetClaimsCheck();
			const gate = createClaimsGate({ chatId: "lat", systemPrompt: () => "", judge, ...(timeoutMs ? { timeoutMs } : {}) })!;
			const msg = asst([text("Pick it by Thursday.")]);
			await gate.settle(msg as never, [user("q"), msg] as never);
		};
		await run(async () => "{\"edits\":[]}");
		await run(async () => JSON.stringify({ edits: [{ find: "by Thursday", replace: "by Friday", why: "unsourced" }] }));
		await run(() => new Promise<string>(() => {}), 30);
		const rows = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { outcome: string; ms: number; chatId: string });
		assert.deepEqual(rows.map((r) => r.outcome), ["passed", "edited", "timed out"]);
		assert.ok(rows.every((r) => r.chatId === "lat" && typeof r.ms === "number"));
	});
	it("off under tests unless LH_CLAIMS_CHECK=1, and LH_CLAIMS_CHECK=0 always wins", () => {
		const before = { ...process.env };
		(process.env as Record<string, string | undefined>).NODE_ENV = "test";
		delete process.env.LH_CLAIMS_CHECK;
		assert.equal(claimsCheckEnabled(), false);
		process.env.LH_CLAIMS_CHECK = "1";
		assert.equal(claimsCheckEnabled(), true);
		process.env.LH_CLAIMS_CHECK = "0";
		assert.equal(claimsCheckEnabled(), false);
		process.env = before;
	});
});

describe("the turn: the learner never sees the draft", async () => {
	const { createFauxCore, fauxAssistantMessage } = await import("@earendil-works/pi-ai");
	const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
	const { newUserMessage } = await import("../src/core/native-messages.ts");
	const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");

	it("streams without the words, delivers the checked words, records them, and the tool ran on them", async () => {
		resetClaimsCheck();
		const faux = createFauxCore({ provider: "anthropic", models: [{ id: "claude-opus-5-5" }] });
		faux.setResponses([
			fauxAssistantMessage([{ type: "toolCall", id: "s1", name: SEND_TO_USER_TOOL, arguments: { message: "So the missed week costs you one thing: you need to pick a paper by Thursday. The planner reserved 15 hours for that, and you don't need anywhere near that. Want to start?" } }], { stopReason: "toolUse" }),
			fauxAssistantMessage(""),
		] as never);
		const agent = createTeacherAgent(undefined, { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, messages: [newUserMessage("I missed the whole week, what should I do?")] as never });
		const gate = createClaimsGate({ chatId: "c", systemPrompt: () => `rules\n\n<!-- session context: changes every turn -->\n\n${STUDYFLOW}`, judge: async () => JSON.stringify({ edits: [
			{ find: "by Thursday", replace: "by Friday 13 November", why: "unsourced" },
			{ find: "The planner reserved 15 hours for that, and you don't need anywhere near that.", replace: "", why: "unsourced" },
		] }) })!;
		let saved: unknown[] = [];
		const handle = runPiTurn({ agent, updateFlushMs: 0, claimsGate: gate, onFinish: (messages) => { saved = messages; } });
		const wire = await new Response(handle.subscribe()).text();
		const events = wire.split("\n\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)) as { type: string; message?: { role?: string } });
		const streamed = events.filter((e) => (e.type === "message_update" || e.type === "message_start") && e.message?.role === "assistant");
		assert.ok(!streamed.some((e) => /Thursday|15 hours/.test(JSON.stringify(e))), "no streaming frame carries the draft's words");
		const shown = JSON.stringify(events.filter((e) => e.message?.role === "assistant").map((e) => e.message));
		assert.ok(!/Thursday|anywhere near/.test(shown), "the draft never reached a view");
		assert.match(shown, /pick a paper by Friday 13 November\. Want to start\?/);
		const rec = JSON.stringify(saved);
		assert.match(rec, /by Friday 13 November\. Want to start\?/);
		assert.doesNotMatch(rec, /pick a paper by Thursday/);
		assert.match(rec, /Shown with a change/, "the send_to_user result tells the model what the learner was shown");
	});
});

describe("the sandbox's --claims flag", () => {
	it("is off by default and parsed when given", async () => {
		const { parseArgs } = await import("../scripts/sandbox-server.mjs");
		assert.equal(parseArgs([]).claims, false);
		assert.equal(parseArgs(["--claims"]).claims, true);
	});
});
