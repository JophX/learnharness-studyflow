/**
 * Guard (7 Nov, item 1b): a prompt, purpose doctrine, tool description or injected reminder may name only tools
 * the session has. The teacher gets `explain` OR `quiz` by mechanic, the prober `recall` OR `probe`; naming the other
 * made the model call a tool the CLI answers "No such tool" for and the lesson died.
 *
 * Builds each role's real agent (system prompt via the agent, tool list from its registry), appends every purpose
 * doctrine that can ride in sessionContext, adds tool descriptions and the plan_init reminder, then fails when a
 * backticked / quoted tool name (or a bare snake_case one) in that text is not in the role's tool list.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";
import { createPracticeAgent, createProberAgent, createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { courseProbeDoctrine, listPurposeSegments, purposeDoctrine } from "../src/agent/prompt-segments.ts";
import { planNodeIdsReminder } from "../src/agent/tools/plan.ts";
import { jobStore } from "../src/store/jobs.ts";
import { chatStore } from "../src/store/chats.ts";
import type { PiEngine } from "../src/agent/models.ts";

function fauxEngine(): PiEngine {
	const faux = createFauxCore({});
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}
type AnyAgent = { state: { systemPrompt: string; tools: Array<{ name: string; description?: string }> } };

const chatId = chatStore.createChat("Prompt tool names guard").id;
const jobs = { chatId, jobStore, spawn: () => {} };
/** Everything chat-handler can append as sessionContext; the course-probe doctrine only ever rides the prober. */
const purposeText = (prober: boolean): string[] => {
	const none: Record<string, boolean> = {};
	return [
		...listPurposeSegments().map((s) => purposeDoctrine(s.purpose, none) ?? ""),
		...(prober ? [courseProbeDoctrine(none) ?? ""] : []),
	];
};

const SEP = "\n\n---\n\n";
interface Role { name: string; agent: AnyAgent; extra: string[] }
function roles(): Role[] {
	const sessionContext = purposeText(false).join(SEP);
	const proberContext = purposeText(true).join(SEP);
	const teacher = (explain: boolean) =>
		createTeacherAgent({ chatStore, ...jobs }, { engine: fauxEngine(), sessionContext, toolToggles: explain ? { explain: true } : {} }) as unknown as AnyAgent;
	const free = teacher(true);
	const choice = teacher(false);
	return [
		{ name: "teacher (choice: quiz)", agent: choice, extra: [planReminder("quiz")] },
		{ name: "teacher (free recall: explain)", agent: free, extra: [planReminder("explain")] },
		{ name: "prober (probe)", agent: createProberAgent({ chatStore, deliver: () => {}, ...jobs }, { engine: fauxEngine(), sessionContext: proberContext }) as unknown as AnyAgent, extra: [] },
		{ name: "practice", agent: createPracticeAgent({ chatId, chatStore, jobs }, { engine: fauxEngine(), sessionContext }) as unknown as AnyAgent, extra: [] },
	];
}
/** The reminder plan_init returns to the model (the real builder; planTools passes its quizTool to it). */
const planReminder = (quizTool: string): string => planNodeIdsReminder(quizTool);

// Words that are also tool names but are fields/levels there: the course-probe evidence LEVELS (recall, explain) and probe_done's `evidence` field.
const SELF_SERVE = /^- `(recall|explain)`:|kind "explain"|`credits`|Each strand carries `evidence`/;

/** Every tool name any role carries. */
function universe(rs: Role[]): Set<string> {
	const u = new Set<string>(["quiz", "explain", "probe", "recall"]);
	for (const r of rs) for (const t of r.agent.state.tools) u.add(t.name);
	return u;
}

/** Mentions of a known tool name in text: backticked, quoted, or (snake_case names only) bare. */
export function mentions(text: string, names: Set<string>): string[] {
	const found = new Set<string>();
	for (const line of text.split(/\r?\n/)) {
		if (SELF_SERVE.test(line)) continue;
		for (const m of line.matchAll(/`([a-z][a-z0-9_]*)`|"([a-z][a-z0-9_]*)"|'([a-z][a-z0-9_]*)'/g)) {
			const n = m[1] ?? m[2] ?? m[3]!;
			if (names.has(n)) found.add(n);
		}
		for (const m of line.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) if (names.has(m[0])) found.add(m[0]);
	}
	return [...found];
}

describe("prompts and tool descriptions name only tools the session has", () => {
	const rs = roles();
	const names = universe(rs);
	for (const r of rs) {
		it(r.name, () => {
			const have = new Set(r.agent.state.tools.map((t) => t.name));
			assert.ok(!r.agent.state.systemPrompt.includes("{{"), "an unfilled placeholder reached the model");
			const sources: Array<[string, string]> = [
				["system prompt", r.agent.state.systemPrompt],
				...r.agent.state.tools.map((t): [string, string] => [`description of ${t.name}`, t.description ?? ""]),
				...r.extra.map((t): [string, string] => ["plan_init reminder", t]),
			];
			const bad: string[] = [];
			for (const [where, text] of sources) for (const n of mentions(text, names)) if (!have.has(n)) bad.push(`${where} names \`${n}\`: ${text.split(/\r?\n/).find((l) => l.includes(n))?.trim().slice(0, 100)}`);
			assert.deepEqual(bad, [], `${r.name} has [${[...have].join(", ")}]`);
		});
	}
	it("the teacher's plan_init reminder names its own quizzing tool", () => {
		assert.match(planReminder("explain"), /every explain call/);
		assert.match(planReminder("quiz"), /every quiz call/);
	});
});

describe("setup subagent prompts name only their own tools", () => {
	const dir = path.join(import.meta.dirname, "..", "src");
	const src = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
	const prompt = (n: string) => fs.readFileSync(path.join(dir, "agent", "prompts", "setup", n), "utf8");
	// prompt file -> the tools its run carries (submit tool + extraTools), each verified against the source below
	const finderTools = [...src("server/course-setup/find-material/tools.ts").matchAll(/name: "([a-z_]+)", label/g)].map((m) => m[1]!);
	const cases: Array<[string, string, string[]]> = [
		["exam-parse.md", "server/course-setup/exams.ts", ["submit_exam"]],
		["exam-tags.md", "server/course-setup/skill-map.ts", ["submit_exam_tags"]],
		["skill-map.md", "server/course-setup/skill-map.ts", ["submit_skill_map"]],
		["course-plan.md", "server/course-setup/plan.ts", ["submit_plan_skeleton", "submit_plan_module", "read", "grep"]],
		["course-plan-module.md", "server/course-setup/plan.ts", ["submit_plan_module", "read", "grep"]],
		["find-material.md", "server/course-setup/find-material/run.ts", finderTools],
	];
	const all = new Set(["submit_exam", "submit_exam_tags", "submit_skill_map", "submit_plan_skeleton", "submit_plan_module", "read", "grep", "ls", "find", ...finderTools]);
	for (const [file, source, have] of cases) {
		it(file, () => {
			assert.ok(have.length > 0);
			for (const t of have.filter((t) => t.startsWith("submit_"))) assert.ok(src(source).includes(`"${t}"`), `${source} no longer declares ${t}`);
			const bad = mentions(prompt(file), all).filter((n) => !have.includes(n));
			assert.deepEqual(bad, [], `${file} names tools its run lacks`);
		});
	}
});

describe("placeholders follow the session's tool set", () => {
	it("the teacher's question-tool placeholders follow its own tool set", () => {
		const [choice, free, prober] = roles();
		assert.match(choice!.agent.state.systemPrompt, /quizzing tool is `quiz`/);
		assert.match(free!.agent.state.systemPrompt, /quizzing tool is `explain`/);
	});
	it("evidence guidance covers plan-less sessions: the concept's name when there is no course plan", () => {
		const teacher = roles()[0]!.agent.state.systemPrompt;
		assert.match(teacher, /no course plan[^.]*concept's name/);
		assert.match(teacher, /skill id from the course plan/);
	});
});
