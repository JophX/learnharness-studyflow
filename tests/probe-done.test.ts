/**
 * probe_done — the probe→planning seam tool (docs/archive/probe-teach-split.md §2).
 * Server-side; three outcomes: refusal while a question is open, refusal
 * after the probe is already concluded, ok + handoff queued. The handoff
 * rides the wake pipeline (deliver injected here — no server seam import).
 * Wave B: the record is native history — fixtures are pi messages, the
 * pending-question gate is the dangling-question scan, and the handoff is
 * a native marker (customType probe-handoff, HANDOFF_TEXT content).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { courseCheckGate, probeDoneTool, probeGate, probeNextTool } from "../src/agent/tools/probe.ts";
import { createProberTools } from "../src/agent/tools.ts";
import { courseProbeDoctrine, listSourceSegments } from "../src/agent/prompt-segments.ts";
import { isChatPurpose } from "../src/core/contracts/chat.ts";
import type { ChatStore, JobStore } from "../src/core/ports.ts";
import { DEFAULT_BUDGET, GAIN_FLOOR, probeNext, type CourseAssessment, type ProbeSkill } from "../src/core/probe-select.ts";
import { readAssessment, saveAssessment } from "../src/store/learner.ts";
import type { SteerMessage } from "../src/core/contracts.ts";
import { hasProbeDone, type LhMessage } from "../src/core/native-messages.ts";
import { phaseAt3Lh } from "../src/core/phases.ts";
import { HANDOFF_TEXT } from "../src/core/contracts.ts";
import { chatStore } from "../src/store/chats.ts";
import { PATHS } from "../config.ts";

const dataDir = PATHS.data;
fs.mkdirSync(dataDir, { recursive: true });

const createdChats: string[] = [];
after(() => {
	for (const id of createdChats) {
		try {
			fs.unlinkSync(path.join(PATHS.chats, `${id}.json`));
		} catch {
			/* scratch cleanup, best effort */
		}
	}
});

function newChat(title: string): string {
	const chat = chatStore.createChat(title);
	createdChats.push(chat.id);
	return chat.id;
}

const ASSESSMENT = {
	strands: [
		{ strand: "the derivative as a limit", assessment: "Floor: slope intuition. Ceiling: formal ε–δ." },
	],
	summary: "Enter at the formal definition.",
};

/** A native assistant message carrying one tool call (the minimal fixture
 *  shape the scans read — role assistant, content blocks). */
function assistantWithCall(id: string, toolName: string, args: unknown): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: `call_${id}`, name: toolName, arguments: args as never }],
		api: "openai-completions",
		provider: "openrouter",
		model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		stopReason: "stop",
		timestamp: Date.now(),
	} as never;
}

async function execute(tools: ReturnType<typeof probeDoneTool>, input: unknown) {
	const t = tools.probe_done!;
	assert.ok(typeof t.execute === "function");
	return t.execute("test", input).then((r) => r.details as { ok: boolean; error?: string });
}

describe("probe_done: the probe→planning seam", () => {
	it("ok path: records the assessment and queues the handoff steer (deterministic id)", async () => {
		const chatId = newChat("Probe: ok");
		const delivered: SteerMessage[] = [];
		const tools = probeDoneTool({ chatId, chatStore, gate: () => null, deliver: (s) => delivered.push(s) });

		const res = await execute(tools, { assessment: ASSESSMENT });
		assert.equal(res.ok, true);
		assert.equal(res.error, undefined);
		assert.equal(delivered.length, 1, "the handoff is queued exactly once");
		assert.equal(delivered[0]!.id, `steer_probe_${chatId}`);
		// Native marker (Wave B): the model-facing HANDOFF_TEXT rides content;
		// the UI keys off customType; the chat id rides details.
		assert.equal(delivered[0]!.customType, "probe-handoff");
		assert.equal(delivered[0]!.content, HANDOFF_TEXT);
		assert.equal((delivered[0]!.details as { chatId: string }).chatId, chatId);
	});

	it("REFUSES while a question is still open — resolve it first", async () => {
		const chatId = newChat("Probe: open question");
		chatStore.saveMessages(chatId, [
			assistantWithCall("m1", "quiz", { question: "q?", options: [{ label: "a" }], correctAnswer: "a" }),
		]);
		const delivered: SteerMessage[] = [];
		const tools = probeDoneTool({ chatId, chatStore, gate: () => null, deliver: (s) => delivered.push(s) });

		const res = await execute(tools, { assessment: ASSESSMENT });
		assert.equal(res.ok, false);
		assert.match(res.error!, /question is still open/i);
		assert.equal(delivered.length, 0, "nothing queued on refusal");
	});

	it("REFUSES a second conclusion — probe_done fires exactly once", async () => {
		const chatId = newChat("Probe: twice");
		chatStore.saveMessages(chatId, [
			assistantWithCall("m1", "probe_done", { assessment: ASSESSMENT }),
			{
				id: "m1r",
				role: "toolResult",
				toolCallId: "call_m1",
				toolName: "probe_done",
				content: [{ type: "text", text: "ok" }],
				isError: false,
				timestamp: Date.now(),
			} as never,
		]);
		const delivered: SteerMessage[] = [];
		const tools = probeDoneTool({ chatId, chatStore, gate: () => null, deliver: (s) => delivered.push(s) });

		const res = await execute(tools, { assessment: ASSESSMENT });
		assert.equal(res.ok, false);
		assert.match(res.error!, /already concluded/i);
		assert.equal(delivered.length, 0);
	});

	it("REFUSES an unknown chat defensively", async () => {
		const tools = probeDoneTool({ chatId: "chat_nonexistent", chatStore, deliver: () => {} });
		const res = await execute(tools, { assessment: ASSESSMENT });
		assert.equal(res.ok, false);
		assert.match(res.error!, /not found/i);
	});

	it("a deliver failure never fails the call — the assessment records; the wake is recoverable-by-design", async () => {
		const chatId = newChat("Probe: deliver crash");
		const tools = probeDoneTool({
			gate: () => null,
			chatId,
			chatStore,
			deliver: () => {
				throw new Error("queue exploded");
			},
		});
		const res = await execute(tools, { assessment: ASSESSMENT });
		assert.equal(res.ok, true, "ok:true even when the queue is lost — the next client message constructs the teacher off the transcript seam");
	});
});

/** A real record result, distinct from the calling assistant message. */
function probeResult(overrides: Partial<Extract<LhMessage, { role: "toolResult" }>> = {}): LhMessage {
	return {
		id: "probe-result", role: "toolResult", toolCallId: "call_probe", toolName: "probe_done",
		content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1,
		...overrides,
	};
}

const probeCall = () => assistantWithCall("probe", "probe_done", { assessment: ASSESSMENT });
const failedProbeCall = (stopReason: "error" | "aborted"): LhMessage => ({ ...probeCall(), stopReason } as LhMessage);
const incompleteProbes: Array<[string, () => LhMessage[]]> = [
	["unmatched call", () => [probeCall()]],
	["errored result", () => [probeCall(), probeResult({ isError: true })]],
	["explicit refusal without isError", () => [probeCall(), probeResult({ details: { ok: false, error: "refused" } })]],
	["result without a call", () => [probeResult()]],
	["wrong call id", () => [probeCall(), probeResult({ toolCallId: "other" })]],
	["wrong result tool name", () => [probeCall(), probeResult({ toolName: "plan_init" })]],
	["wrong call tool name", () => [assistantWithCall("probe", "plan_init", {}), probeResult()]],
	["result before the call", () => [probeResult(), probeCall()]],
	["failed calling generation", () => [failedProbeCall("error"), probeResult({ details: { ok: true } })]],
	["aborted calling generation", () => [failedProbeCall("aborted"), probeResult({ details: { ok: true } })]],
];

describe("probe completion: matched successful results only (PR130 foundation)", () => {
	for (const [name, messages] of incompleteProbes) {
		it(`${name} keeps probing open and allows a fresh conclusion`, async () => {
			const chatId = newChat(`Probe recovery: ${name}`);
			const before = messages();
			const snapshot = structuredClone(before);
			chatStore.saveMessages(chatId, before);
			assert.equal(hasProbeDone(before), false);
			assert.equal(phaseAt3Lh(before), "probe");
			const delivered: SteerMessage[] = [];
			const tools = probeDoneTool({ chatId, chatStore, gate: () => null, deliver: (s) => delivered.push(s) });
			assert.equal((await execute(tools, { assessment: ASSESSMENT })).ok, true);
			assert.equal(delivered.length, 1, "only the fresh invocation queues a handoff");
			assert.deepEqual(before, snapshot, "the scans never mutate history");
			assert.deepEqual(chatStore.getChat(chatId)!.messages, snapshot, "the tool does not delete or replay saved attempts");
		});
	}

	for (const [name, result] of [
		["current acknowledgment", probeResult({ details: { ok: true } })],
		["older clean acknowledgment without details", probeResult()],
		["older clean acknowledgment without ok", probeResult({ details: { assessment: ASSESSMENT } })],
	] as const) {
		it(`${name} concludes exactly at the matching result`, () => {
			const messages = [probeCall(), result];
			const before = structuredClone(messages);
			assert.equal(hasProbeDone(messages), true);
			assert.equal(phaseAt3Lh(messages, 0), "probe", "a future result cannot conclude an earlier prefix");
			assert.equal(phaseAt3Lh(messages, 1), "plan");
			assert.deepEqual(messages, before);
		});
	}
});

describe("the probe cannot skip asking and testing", () => {
	const asked = (name: string, text = "ok") => ({ role: "toolResult", toolName: name, content: [{ type: "text", text: JSON.stringify({ kind: "explain", text }) }] }) as never as LhMessage;
	const strands = [{ strand: "a", evidence: "said ok" }, { strand: "b", evidence: "said ok" }, { strand: "c", evidence: "said ok" }];
	const target = { format: "lesson", depth: "use", words: "from scratch" };
	const withFoundation = strands.map((s, i) => ({ ...s, foundation: i === 0 }));
	const answered = [asked("ask_user_question", "said ok"), asked("quiz"), asked("explain"), asked("recall")];
	it("refuses without a target, without asking, and without enough checks", () => {
		assert.match(probeGate([], { assessment: { strands } }) ?? "", /target is missing/);
		assert.match(probeGate([], { assessment: { strands, target } }) ?? "", /never asked/);
		assert.match(probeGate([asked("ask_user_question"), asked("quiz")], { assessment: { strands, target } }) ?? "", /1 of at least 3/);
	});
	it("needs the strands behind the target", () => {
		assert.match(probeGate(answered, { assessment: { strands: strands.slice(0, 1), target } }) ?? "", /every prerequisite/);
		assert.equal(probeGate(answered, { assessment: { strands: withFoundation, coverage: [], target } }), null);
	});
	it("a quick answer needs one check", () => {
		assert.equal(probeGate([asked("ask_user_question"), asked("quiz")], { assessment: { strands: [{ strand: "a" }], target: { format: "quick" } } }), null);
	});
	it("refuses a strand they never answered about", () => {
		const m = [...answered, asked("recall", "I don't know the formula")];
		const listed = [{ strand: "Mathematical background", evidence: "follows the notation well" }, { strand: "b", evidence: "I don't know the formula" }, { strand: "c", evidence: "said ok" }];
		const why = probeGate(m, { assessment: { strands: listed, target: { ...target, depth: "idea" } } }) ?? "";
		assert.match(why, /no evidence for Mathematical background\./);
		const noQuote = probeGate(m, { assessment: { strands: [{ strand: "x" }, ...listed.slice(1)], target: { ...target, depth: "idea" } } }) ?? "";
		assert.match(noQuote, /no evidence for x\./);
	});
	it("never takes the correct answer for their words", () => {
		const question = { role: "assistant", content: [{ type: "toolCall", name: "recall", arguments: { correctAnswer: "the score function identity" } }] } as never as LhMessage;
		const m = [...answered, question];
		assert.match(probeGate(m, { assessment: { strands: [{ strand: "a", evidence: "the score function identity" }, ...strands.slice(1)], target } }) ?? "", /no evidence for a\./);
	});
	it("build or math cannot conclude without tested foundations", () => {
		const deep = [...answered, asked("quiz"), asked("recall")];
		const build = { ...target, depth: "build" };
		assert.match(probeGate(answered, { assessment: { strands, target: build } }) ?? "", /3 of at least 5/);
		assert.match(probeGate(deep, { assessment: { strands, coverage: [], target: build } }) ?? "", /0 of at least 2 foundation/);
		const two = strands.map((s, i) => ({ ...s, foundation: i < 2 }));
		assert.equal(probeGate(deep, { assessment: { strands: two, coverage: [], target: build } }), null);
	});
	it("a quote matches across punctuation and line breaks", () => {
		const m = [...answered, asked("recall", 'I don\'t know "the formula"\nat all')];
		assert.equal(probeGate(m, { assessment: { strands: [{ strand: "a", evidence: "don't know the formula at all", foundation: true }, ...strands.slice(1)], coverage: [], target } }), null);
	});
});

describe("everything the learner names must be tested or waived (item 129)", () => {
	const asked = (name: string, text: string) => ({ role: "toolResult", toolName: name, content: [{ type: "text", text }] }) as never as LhMessage;
	const said = (text: string) => ({ role: "user", content: text }) as never as LhMessage;
	const m = [said("I know some linear algebra and I have played a lot of strategy games"), asked("ask_user_question", "build it"), asked("quiz", "matrix product is rows times columns"), asked("explain", "that is fine"), asked("recall", "that is fine")];
	const strands = [{ strand: "matrices", evidence: "matrix product is rows times columns", foundation: true }, { strand: "b", evidence: "build it" }, { strand: "c", evidence: "that is fine" }];
	const target = { format: "lesson", depth: "use", words: "x" };
	const la = { item: "linear algebra", source: "learner" as const, quote: "some linear algebra" };
	const games = { item: "strategy games", source: "learner" as const, quote: "played a lot of strategy games" };
	it("refuses a conclusion with no coverage list", () => {
		assert.match(probeGate(m, { assessment: { strands, target } }) ?? "", /coverage is missing/);
	});
	it("refuses a learner-named item that no strand tested and no waiver covers", () => {
		const why = probeGate(m, { assessment: { strands, coverage: [{ ...la, strand: "matrices" }, games], target } }) ?? "";
		assert.match(why, /strategy games: neither tested/);
		assert.doesNotMatch(why, /linear algebra/);
	});
	it("refuses a quote they never said, and a waiver that is not their words", () => {
		assert.match(probeGate(m, { assessment: { strands, coverage: [{ ...la, quote: "I am an expert at calculus", strand: "matrices" }], target } }) ?? "", /linear algebra: no exact quote/);
		assert.match(probeGate(m, { assessment: { strands, coverage: [{ ...la, strand: "matrices" }, { ...games, waiver: "they do not need it" }], target } }) ?? "", /waiver is not their words/);
	});
	it("accepts tested or waived-in-their-words items", () => {
		assert.equal(probeGate(m, { assessment: { strands: [...strands, { strand: "games", evidence: "build it" }], coverage: [{ ...la, strand: "matrices" }, { ...games, strand: "games" }], target } }), null);
		const skip = [...m, said("skip the games part, I do not want questions on strategy games")];
		assert.equal(probeGate(skip, { assessment: { strands, coverage: [{ ...la, strand: "matrices" }, { ...games, waiver: "skip the games part" }], target } }), null);
	});
	it("a foundation the target depends on is tested or waived the same way", () => {
		const build = { format: "course", depth: "build", words: "x" };
		const deep = [...m, asked("quiz", "that is fine"), asked("recall", "that is fine")];
		const dep = { item: "gradients", source: "target" as const };
		assert.match(probeGate(deep, { assessment: { strands, coverage: [{ ...la, strand: "matrices" }, dep], target: build } }) ?? "", /gradients: neither tested/);
	});
});

describe("choosing a course keeps them in this session", () => {
	it("turns the session into the course session, on Opus", async () => {
		const chat = chatStore.createChat("explain upgo");
		chatStore.saveSettings(chat.id, { model: { provider: "claude-code", id: "sonnet" }, thinkingLevel: "medium" });
		const plannerSettings = () => ({ model: { provider: "claude-code", id: "opus" }, thinkingLevel: "max" as const });
		const tool = probeDoneTool({ chatId: chat.id, chatStore, gate: () => null, deliver: () => {}, plannerSettings }).probe_done!;
		const assessment = { strands: [{ strand: "a", assessment: "b" }], target: { format: "course", depth: "build", words: "from scratch" } };
		await tool.execute("call-1", { assessment } as never);
		const after = chatStore.getChat(chat.id)!;
		assert.equal(after.planner, true);
		assert.equal(after.settings?.model?.id, "opus");
	});
	it("switches to the planner role it is given (opus/max)", async () => {
		const chat = chatStore.createChat("explain upgo");
		chatStore.saveSettings(chat.id, { model: { provider: "claude-code", id: "sonnet" }, thinkingLevel: "medium" });
		const plannerSettings = () => ({ model: { provider: "claude-code", id: "opus" }, thinkingLevel: "max" as const });
		const tool = probeDoneTool({ chatId: chat.id, chatStore, gate: () => null, deliver: () => {}, plannerSettings }).probe_done!;
		await tool.execute("call-1", { assessment: { strands: [{ strand: "a", assessment: "b" }], target: { format: "course", depth: "build", words: "x" } } } as never);
		assert.deepEqual(chatStore.getChat(chat.id)!.settings, { model: { provider: "claude-code", id: "opus" }, thinkingLevel: "max" });
	});
	it("leaves a lesson alone", async () => {
		const chat = chatStore.createChat("explain upgo");
		const tool = probeDoneTool({ chatId: chat.id, chatStore, gate: () => null, deliver: () => {} }).probe_done!;
		await tool.execute("call-1", { assessment: { strands: [{ strand: "a", assessment: "b" }], target: { format: "lesson", depth: "use", words: "use it" } } } as never);
		assert.equal(chatStore.getChat(chat.id)!.planner, undefined);
	});
});

// ─── C08: the course entry probe ────────────────────────────────────────

const many: ProbeSkill[] = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, prerequisites: [] }));
const half = Object.fromEntries(many.map((s) => [s.id, 0.5]));
const w = Object.fromEntries(many.map((s) => [s.id, 1]));

after(() => {
	fs.rmSync(path.join(PATHS.data, "exams", "probefolder"), { recursive: true, force: true });
	fs.rmSync(path.join(PATHS.data, "learner", "assessments"), { recursive: true, force: true });
});

describe("stopping", () => {
	it("at the budget: 25 questions by default", () => {
		assert.equal(DEFAULT_BUDGET, 25);
		assert.equal(probeNext({ map: many, belief: half, weights: w, asked: many.slice(0, 24).map((s) => s.id) }).stop, false);
		const r = probeNext({ map: many, belief: half, weights: w, asked: many.slice(0, 25).map((s) => s.id) });
		assert.deepEqual(r, { stop: true, reason: "budget" });
		assert.equal(probeNext({ map: many, belief: half, weights: w, asked: ["s0", "s1"], budget: 2 }).stop, true);
	});
	it("when the best remaining question would teach the map less than 0.05 bits", () => {
		assert.equal(GAIN_FLOOR, 0.05);
		const sure = Object.fromEntries(many.map((s) => [s.id, 0.999]));
		assert.deepEqual(probeNext({ map: many, belief: sure, weights: w, asked: [] }), { stop: true, reason: "gain-floor" });
	});
	it("when every skill was asked about", () => {
		const two: ProbeSkill[] = [{ id: "x", prerequisites: [] }, { id: "y", prerequisites: [] }];
		assert.deepEqual(probeNext({ map: two, belief: { x: 0.5, y: 0.5 }, weights: { x: 1, y: 1 }, asked: ["x", "y"] }), { stop: true, reason: "done" });
	});
});

describe("the saved assessment", () => {
	const a: CourseAssessment = {
		folder: "reglerteknik", at: "2026-11-06T09:00:00.000Z", belief: { stability: 0.62, "least-squares": 0.1 }, asked: ["stability"], answers: [{ skill: "stability", correct: true, itemId: "2024-01-12:3c" }],
		selfReport: { stability: "can" }, calibration: { can: 0.4 },
		goal: { grade: "5", interests: ["PID tuning"], attendsLectures: false, aloneAssignments: ["Laboration 1"], weeklyHours: 12 },
		history: { status: "failed", lastScore: 0.4, examDate: "2026-10-28", note: "Missed pass by 4 points" },
		baseline: 0.31, done: false,
	};
	it("round-trips through data/learner/assessments/<slug>.json", () => {
		saveAssessment(a);
		assert.ok(fs.existsSync(path.join(PATHS.data, "learner", "assessments", "reglerteknik.json")));
		assert.deepEqual(readAssessment("reglerteknik"), a);
		assert.equal(readAssessment("nothing"), null);
	});
});

describe("the probe_next tool on a folder with a skill map and a bank", () => {
	const folder = "probefolder";
	it("answers with the next skill and an unseen exam item, records each answer, and ends with the baseline", async () => {
		const dir = path.join(PATHS.data, "exams", folder);
		fs.mkdirSync(dir, { recursive: true });
		const skills = [
			{ id: "feedback", name: "Feedback", description: "", prerequisites: [], sources: [] },
			{ id: "stability", name: "Stability", description: "", prerequisites: ["feedback"], sources: [] },
		];
		fs.writeFileSync(path.join(dir, "skill-map.json"), JSON.stringify({ version: 1, folder, draft: true, skills, updatedAt: "now" }));
		const item = (id: string, n: number, sk: string[], points: number) => ({ id, n, points, stem: "q", text: `Question ${id}`, type: "compute" as const, skills: sk });
		fs.writeFileSync(path.join(dir, "bank.json"), JSON.stringify({
			version: 1, folder, updatedAt: "now",
			exams: [{ docId: "d", file: "f", title: "Tentamen 2024", date: "2024-01-12", items: [item("2024-01-12:1a", 1, ["stability"], 5), item("2024-01-12:2a", 2, ["feedback"], 5)], check: { sum: 10, ok: true, status: "verified", problems: [], unverified: [] }, retried: false, parsedAt: "now" }],
		}));
		const tool = probeNextTool({ folder });
		const run = async (input: object) => JSON.parse(((await tool.probe_next!.execute("t", input as never)) as { content: { text: string }[] }).content[0]!.text);
		// Both units have an exam item, so both are worth a task. History failed, 0.4: every unit starts at 0.15 + 0.4/2 = 0.35.
		const first = await run({ history: { status: "failed", lastScore: 0.4 } });
		assert.equal(first.stop, false);
		assert.equal(first.kind, "explain");
		assert.equal(first.skill, "feedback");
		assert.equal(first.item, undefined, "an explanation is asked without an exam question");
		// They explained it well: the same unit is next, as one short task, from an unseen exam item
		// (task gain 5 x applyOwnGain(0.9 x 0.5) = 5 x 0.5264 = 2.632, above explaining stability, 2.445).
		const second = await run({ credits: [{ unit: "feedback", level: "explain", ok: true }] });
		assert.deepEqual([second.kind, second.skill, second.item.id], ["apply", "feedback", "2024-01-12:2a"]);
		const third = await run({ credits: [{ unit: "feedback", level: "apply", ok: false, note: "sign error in the loop" }] });
		assert.deepEqual([third.kind, third.skill], ["explain", "stability"]);
		const fourth = await run({ credits: [{ unit: "stability", level: "explain", ok: true }] });
		assert.deepEqual([fourth.kind, fourth.skill], ["apply", "stability"]);
		const last = await run({ credits: [{ unit: "stability", level: "apply", ok: true }] });
		assert.equal(last.stop, true);
		assert.equal(last.reason, "done");
		assert.ok(last.baseline >= 0 && last.baseline <= 1);
		assert.match(last.summary, /^You already hold 2 of 2 concepts/);
		const saved = readAssessment(folder)!;
		assert.equal(saved.answers.length, 4);
		assert.equal(saved.done, true);
		assert.equal(saved.history?.status, "failed");
		// Understanding and applying are two facts: feedback was explained and failed on a task.
		const mine = (await import("../src/store/learner.ts")).skillRecord(folder, "feedback")!;
		assert.deepEqual(mine.evidence.map((x) => [x.level, x.correct]), [["explain", true], ["apply", false], ["recall", true], ["recall", true]]);
		// The last two are implied by stability being shown (it rests on feedback): recall level, never explain or apply.
		assert.equal(mine.evidence[1]!.issue?.text, "sign error in the loop");
	});

	it("a course with nothing to check says so, and a unit that is not in the course is refused", async () => {
		const none = probeNextTool({ folder: "emptyfolder" });
		const out = JSON.parse(((await none.probe_next!.execute("t", {} as never)) as { content: { text: string }[] }).content[0]!.text);
		assert.equal(out.stop, true);
		assert.equal(out.reason, "no-units");
		const bad = JSON.parse(((await probeNextTool({ folder }).probe_next!.execute("t", { credits: [{ unit: "nonsense", level: "explain", ok: true }] } as never)) as { content: { text: string }[] }).content[0]!.text);
		assert.equal(bad.error, undefined, "a free name never rejects the whole call");
		assert.equal(bad.unresolved, undefined);
		assert.equal(bad.kept[0], "nonsense", "it is kept as an extra, not dropped");
	});
});

describe("the course probe is wired into the prober", () => {
	const ctx = { chatId: "c1", deliver: () => {}, jobStore: {} as unknown as JobStore, spawn: () => {}, chatStore: {} as unknown as ChatStore };
	it("probe_next is in the prober's registry only for a course probe", () => {
		assert.equal("probe_next" in createProberTools(ctx), false);
		assert.equal("probe_next" in createProberTools({ ...ctx, probeFolder: "reglerteknik" }), true);
		assert.equal("probe_done" in createProberTools({ ...ctx, probeFolder: "reglerteknik" }), true);
	});
	it("the doctrine is loaded for a course probe and not composed into an ordinary probe", () => {
		assert.equal(isChatPurpose("course-probe"), true);
		assert.match(courseProbeDoctrine({}) ?? "", /the course check/i);
		assert.equal(listSourceSegments("prober").some((x) => x.path.includes("20-course-probe")), false);
	});
});

describe("the course check (setup's Create the plan) ends with probe_done", () => {
	const res = (name: string, text: string) => ({ role: "toolResult", toolName: name, content: [{ type: "text", text }] }) as never as LhMessage;
	const strands = [{ strand: "transforms", assessment: "Floor: 2D rotation. Ceiling: composing in the wrong order.", evidence: "rotate then translate" }];
	const checks = [res("probe", "rotate then translate"), res("probe", "no idea"), res("recall", "I don't know")];
	it("may conclude only after probe_next said stop, three knowledge checks, and strands quoting their words", () => {
		assert.match(courseCheckGate(checks, { assessment: { strands } }) ?? "", /not finished/);
		const going = [...checks, res("probe_next", JSON.stringify({ stop: false, kind: "explain" }))];
		assert.match(courseCheckGate(going, { assessment: { strands } }) ?? "", /not finished/);
		const stopped = [...checks, res("probe_next", JSON.stringify({ stop: true, reason: "gain-floor" }))];
		assert.equal(courseCheckGate(stopped, { assessment: { strands } }), null);
		assert.match(courseCheckGate(stopped.slice(1), { assessment: { strands } }) ?? "", /2 of at least 3/);
		assert.match(courseCheckGate(stopped, { assessment: { strands: [{ ...strands[0]!, evidence: "never said this" }] } }) ?? "", /no evidence for transforms/);
		assert.equal(courseCheckGate(stopped, { assessment: { strands: [{ strand: "x", evidence: "I don't know" }] } }), null, "\"I don't know\" is a complete answer");
	});
	it("records the map on the course's assessment, hands nothing to a teacher, and is not a course-design session", async () => {
		const chat = chatStore.createChat("Course check: CG");
		createdChats.push(chat.id);
		chatStore.setFolder(chat.id, "cg-check");
		chatStore.patchChat(chat.id, { purpose: "course-probe" });
		chatStore.saveMessages(chat.id, [res("probe", "rotate then translate"), res("probe", "x"), res("probe", "y"), res("probe_next", JSON.stringify({ stop: true }))]);
		const delivered: SteerMessage[] = [];
		const out = await probeDoneTool({ chatId: chat.id, chatStore, deliver: (s) => delivered.push(s) }).probe_done!.execute("t", { assessment: { strands, target: { format: "course", depth: "use" } } } as never);
		assert.deepEqual(out.details, { ok: true });
		assert.equal(delivered.length, 0, "no teacher handoff: setup writes the plan");
		assert.equal(chatStore.getChat(chat.id)!.planner, undefined);
		const saved = readAssessment("cg-check")!;
		assert.ok(saved.concludedAt && saved.done);
		assert.equal(saved.strands?.[0]?.strand, "transforms");
		assert.match((out.content[0] as { text: string }).text, /^Recorded\./);
	});
});
