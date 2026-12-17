/**
 * docs/design/opening-policy.md, the deterministic part: code states the facts and holds the invariants, the model applies one
 * principle. Covered here: the facts block (item 1), the plan's fit derived from evidence (items 1, 4), a map never sent twice
 * (item 7), no chat born past the probe (item 3), the moves' tools in every chat kind (item 9), the principle composed once
 * (item 2, and the Delete list), and the scoped probe (item 5). The real-model replays are planned in
 * docs/design/opening-policy-tests.md. Run through scripts/test-safe.mjs (throwaway LH_DATA_DIR).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-opening-policy-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
const { factsLines, planFact, mapShownIn, COURSE_MAP_MARK, MOVE_TOOLS } = await import("../src/core/opening-facts.ts");
const { courseMapFigure, carriesMap, saidInLast } = await import("../src/core/course-map.ts");
const { courseMapTools, withMapOnce } = await import("../src/agent/tools/course-map.ts");
const { sessionState, stateBlock } = await import("../src/core/session-state.ts");
const { chatAgent } = await import("../src/core/chat-role.ts");
const { createTeacherTools, createProberTools } = await import("../src/agent/tools.ts");
const { companionTools } = await import("../src/agent/tools/companion.ts");
const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { planningDoctrine, runbookDoctrine, purposeDoctrine } = await import("../src/agent/prompt-segments.ts");
const { knowCheckStep } = await import("../src/store/know-check.ts");
const { readAssessment } = await import("../src/store/learner.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const ROOT = path.join(import.meta.dirname, "..");
const DAY = 86_400_000;
const T0 = Date.parse("2026-11-12T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("the plan's fit is derived from evidence, never set", () => {
	const unit = (name: string, ...at: number[]) => ({ name, shownAt: at.map(iso) });
	it("no plan, a plan with nothing shown, and a plan with an unreadable date are not fitted", () => {
		assert.deepEqual(planFact(null), { state: "none" });
		assert.equal(planFact({ writtenAt: iso(T0), units: [unit("shading"), unit("rasterisation")] }).state, "prepared");
		assert.equal(planFact({ writtenAt: "soon", units: [unit("shading", T0 - DAY)] }).state, "prepared");
	});
	it("evidence shown only after the plan was written does not fit it", () => {
		assert.equal(planFact({ writtenAt: iso(T0), units: [unit("shading", T0 + DAY)] }).state, "prepared");
	});
	it("evidence shown before it fits it, named; the course check counts when it came first", () => {
		assert.deepEqual(planFact({ title: "Shading", writtenAt: iso(T0), units: [unit("shading", T0 - DAY), unit("rasterisation")] }), { state: "fitted", title: "Shading", on: ["shading"] });
		assert.deepEqual(planFact({ writtenAt: iso(T0), units: [unit("shading")], check: { at: iso(T0 - DAY) } }), { state: "fitted", on: ["the course check"] });
		assert.equal(planFact({ writtenAt: iso(T0), units: [unit("shading")], check: { at: iso(T0 + DAY) } }).state, "prepared");
	});
	it("new evidence after a fitted plan that has not started makes it stale; a started plan stays fitted", () => {
		const units = [unit("shading", T0 - DAY, T0 + DAY)];
		assert.deepEqual(planFact({ writtenAt: iso(T0), units }), { state: "stale", changed: ["shading"] });
		assert.equal(planFact({ writtenAt: iso(T0), units, started: true }).state, "fitted");
	});
	it("whatever the input, fitted always names evidence that came before the plan (the invariant)", () => {
		for (let seed = 1; seed < 400; seed++) {
			const r = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
			const units = Array.from({ length: 1 + r(4) }, (_, i) => unit(`u${i}`, ...Array.from({ length: r(3) }, () => T0 + (r(5) - 2) * DAY)));
			const check = r(3) === 0 ? { at: iso(T0 + (r(3) - 1) * DAY) } : undefined;
			const f = planFact({ writtenAt: iso(T0), units, started: r(2) === 0, ...(check ? { check } : {}) });
			if (f.state !== "fitted") continue;
			assert.ok(f.on.length > 0);
			for (const name of f.on) {
				if (name === "the course check") assert.ok(check && Date.parse(check.at) <= T0);
				else assert.ok(units.find((u) => u.name === name)!.shownAt.some((t) => Date.parse(t) <= T0), name);
			}
		}
	});
});

describe("the facts block (State block, every turn)", () => {
	const facts = {
		slug: "cg",
		destination: "Computer Graphics: exam 15 Jan (in 64 days)",
		parts: "1. Pipeline (done) > 2. Shading (now) > 3. Ray tracing",
		nextDue: "Lab 3, 19 Nov",
		evidence: [
			{ name: "matrix product", shown: { right: 3, answers: 3, lastAt: iso(T0 - DAY) }, solid: true },
			{ name: "normals", said: { level: "explain", at: iso(T0 - 2 * DAY) } },
			{ name: "C++", outside: "Lab 1 passed" },
			{ name: "Phong" },
		],
		evidenceQuiet: 4,
		plan: { state: "prepared" as const, title: "Shading" },
		timeSaid: "an hour today",
		history: { here: "back" as const, daysAway: 14 },
	};
	it("lists the facts in a fixed order, each evidence item labelled by its basis", () => {
		const lines = factsLines(facts, ["course_map", "probe_next"]);
		assert.deepEqual(lines.map((l) => l.split(":")[0]), ["- Destination", "- Its parts (the course's own facts)", "- Next due", "- Evidence for what comes next", "- Plan", "- History here", "- Can do here"]);
		const ev = lines[3]!;
		assert.match(ev, /matrix product: SHOWN 3 of 3 right, last \d+ Nov \(solid: never ask it\)/);
		assert.match(ev, /normals: only SAID \("explain", \d+ Nov\): a claim, not evidence/);
		assert.match(ev, /C\+\+: shown outside the app: Lab 1 passed/);
		assert.match(ev, /Phong: nothing on record/);
		assert.match(ev, /\(4 more with nothing on record\)/);
		assert.match(lines[2]!, /Lab 3, 19 Nov; they said: an hour today/);
		assert.match(lines[4]!, /prepared \("Shading"\), its start not yet chosen from evidence/);
		assert.match(lines[5]!, /back after 14 days; course map seen: never; level last found out: never/);
		assert.equal(lines[6], "- Can do here: course_map, probe_next");
	});
	it("a said item is never written as shown, and no line names a move", () => {
		const text = factsLines(facts).join("\n");
		assert.doesNotMatch(text, /normals: SHOWN/);
		assert.doesNotMatch(text, /\b(Orient|Find out|Teach|Answer them|ask (them|about)|start (with|by))\b/);
	});
	it("the State block carries them with the chat's move tools only", () => {
		const block = stateBlock(sessionState({ messages: [], nowMs: T0, inputs: { facts }, tools: ["read", "course_map", "send_to_user", "create_course"] }));
		assert.match(block, /- Destination: Computer Graphics/);
		assert.match(block, /- Can do here: course_map, create_course$/m);
		assert.doesNotMatch(block, /Can do here:.*(read|send_to_user)/);
		assert.ok(MOVE_TOOLS.includes("probe_next"));
	});
	it("they are computed for every chat kind: before the agent branches in the handler", () => {
		const handler = fs.readFileSync(path.join(ROOT, "src", "server", "chat-handler.ts"), "utf8");
		const at = handler.indexOf("agentOpts.stateInputs = stateInputsFor(");
		assert.ok(at > 0);
		assert.ok(at < handler.indexOf("PRACTICE BRANCH"), "computed before the practice / companion / prober / teacher split");
		assert.match(fs.readFileSync(path.join(ROOT, "src", "server", "state-inputs.ts"), "utf8"), /const facts = \(\(\) => \{ try \{ return openingFactsFor\(record/);
		assert.match(fs.readFileSync(path.join(ROOT, "src", "agent", "teacher-agent.ts"), "utf8"), /tools: tools\.map\(\(t\) => t\.name\)/);
	});
});

describe("a map is not sent twice", () => {
	const data = { slug: "cg", title: "Computer Graphics", source: "the app's plan of the course", parts: [{ title: "Pipeline", state: "done" as const }, { title: "Shading", state: "now" as const }, { title: "Ray tracing", state: "next" as const }], due: { title: "Lab 3", dateText: "19 Nov" }, exam: "15 Jan" };
	const text = async (p: Promise<unknown>) => { try { return JSON.stringify(await p); } catch (e) { return String((e as Error).message); } };
	const run = (tools: Record<string, { execute: (...a: never[]) => Promise<unknown> }>, args: object) => text(tools.course_map!.execute("m1" as never, args as never, undefined as never));
	it("the figure is small, marked, and drawn from the course's facts", () => {
		const fig = courseMapFigure(data);
		assert.match(fig, /^```mermaid\nflowchart TD\n%% course-map cg\n/);
		assert.match(fig, /2\. Shading \(you are here\)/);
		assert.match(fig, /Next due: Lab 3, 19 Nov/);
		assert.ok(carriesMap(fig, "cg"));
		assert.ok(!carriesMap(courseMapFigure(data, true), "cg"), "an asked-again map is not the refused kind");
		assert.ok(!carriesMap(fig, "other"));
		const many = courseMapFigure({ ...data, parts: Array.from({ length: 12 }, (_, i) => ({ title: `Part ${i}`, state: "next" as const })) });
		assert.match(many, /and 5 more/);
	});
	it("course_map refuses a map they saw unless their last message asks for it, checked as words in it", async () => {
		const seenAt = iso(T0 - DAY);
		let last = "ok continue";
		const tools = courseMapTools({ read: () => ({ data, seenAt }), lastWords: () => last }) as never;
		assert.match(await run(tools, {}), /already seen this course's map/);
		assert.match(await run(tools, { theyAsked: "show me the map again" }), /already seen/, "words not in their message do not count");
		last = "can you show me the map again please";
		const again = await run(tools, { theyAsked: "show me the map again" });
		assert.match(again, /course-map cg asked/);
		const fresh = await run(courseMapTools({ read: () => ({ data }), lastWords: () => "" }) as never, {});
		assert.match(fresh, /%% course-map cg\\n/);
	});
	it("saidInLast is a substring check, nothing more", () => {
		assert.equal(saidInLast("Show me the  MAP again", "show me the map"), true);
		assert.equal(saidInLast("where am I", "show me the map"), false);
		assert.equal(saidInLast(undefined, "map"), false);
		assert.equal(saidInLast("map", "  "), false);
	});
	it("the delivery guard refuses a reply that carries a seen map, and passes everything else", async () => {
		const sent: string[] = [];
		const send = { name: "send_to_user", execute: async (_id: string, args: { message: string }) => { sent.push(args.message); return { content: [{ type: "text", text: "Shown to them." }] }; } };
		const guarded = withMapOnce(send as never, "cg", iso(T0 - DAY)) as typeof send;
		const refused = await guarded.execute("s1", { message: `Here is where you are.\n\n${courseMapFigure(data)}` }) as { isError?: boolean; content: { text: string }[] };
		assert.equal(refused.isError, true);
		assert.match(refused.content[0]!.text, /already saw this course's map/);
		await guarded.execute("s2", { message: courseMapFigure(data, true) });
		await guarded.execute("s3", { message: "Shading next." });
		assert.equal(sent.length, 2);
		assert.equal(withMapOnce(send as never, "cg", undefined), send, "never seen: the tool is untouched");
	});
	it("mapShownIn finds the last delivered map in any chat, ignoring a refused send", () => {
		const call = (id: string, msg: string, ts: number) => ({ role: "assistant", timestamp: ts, content: [{ type: "toolCall", id, name: "send_to_user", arguments: { message: msg } }] });
		const fig = courseMapFigure(data);
		const chats = [
			{ messages: [call("a", fig, T0 - 3 * DAY), call("b", "no map", T0)] },
			{ messages: [call("c", fig, T0 - DAY), { role: "toolResult", toolCallId: "d", isError: true }, call("d", fig, T0)] },
		];
		assert.equal(mapShownIn(chats, "cg"), iso(T0 - DAY));
		assert.equal(mapShownIn(chats, "other"), undefined);
		assert.ok(fig.includes(COURSE_MAP_MARK));
	});
});

describe("no chat is born past the probe", () => {
	const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : []);
	const source = [...files(path.join(ROOT, "src")), ...files(path.join(ROOT, "app"))];
	it("nothing writes the synthetic folder-entry probe_done any more, and its builders are gone", () => {
		for (const f of source) {
			const s = fs.readFileSync(f, "utf8");
			for (const gone of ["newFolderEntryMessages", "newPurposeEntryMessages", "folderEntryText", "bornPastProbe", "BOUND_ENTRY_TEXT", "probeFirst"]) assert.ok(!s.includes(gone), `${path.relative(ROOT, f)} still has ${gone}`);
			const rel = path.relative(ROOT, f).replace(/\\/g, "/");
			// The summary text is kept only to recognise old records (the contract) and to draw their card.
			if (s.includes("FOLDER_ENTRY_SUMMARY")) assert.ok(["src/core/contracts/chat.ts"].includes(rel), `${rel} uses FOLDER_ENTRY_SUMMARY`);
		}
	});
	it("a chat in a course, on a purpose, a lesson or a catch-up is the teacher's from its first turn; only a real probe is the prober's", () => {
		const none = { messages: [] };
		assert.equal(chatAgent({ ...none, folder: "cg" }), "teacher");
		assert.equal(chatAgent({ ...none, purpose: "study" }), "teacher");
		assert.equal(chatAgent({ ...none, lesson: "l1" }), "teacher");
		assert.equal(chatAgent({ ...none, catchUp: {} }), "teacher");
		assert.equal(chatAgent({ ...none, folder: "cg", purpose: "course-probe" }), "prober", "the course check probes to its decision");
		assert.equal(chatAgent(none), "prober");
		assert.equal(chatAgent({ ...none, kind: "companion", folder: "cg" }), "companion");
		assert.equal(chatAgent({ ...none, kind: "practice" }), "practice");
		const concluded = [{ role: "assistant", content: [{ type: "toolCall", id: "p1", name: "probe_done", arguments: {} }] }, { role: "toolResult", toolCallId: "p1", toolName: "probe_done", isError: false, content: [{ type: "text", text: "{}" }] }];
		assert.equal(chatAgent({ folder: "cg", purpose: "course-probe", messages: concluded as never }), "teacher", "a concluded course check hands over");
	});
});

describe("the moves' tools exist in every chat kind that talks with the learner", () => {
	const courseMap = { read: () => ({ error: "none" }), lastWords: () => undefined };
	const createCourse = async () => ({ text: "Created." });
	const probeNext = { scope: () => [] as string[] };
	const store = (runbook?: object) => ({ getChat: () => (runbook ? { runbook } : {}), listChats: () => [], renameChat: () => undefined, patchChat: () => undefined, setFolder: () => undefined, saveImageSnapshot: () => undefined });
	const teacherCtx = (runbook?: object) => ({ chatId: "c1", chatStore: store(runbook), jobStore: { findJobByToolCallId: () => undefined }, spawn: () => undefined, deliver: () => undefined, moves: { courseMap, probeNext }, createCourse }) as never;
	const has = (tools: Record<string, unknown>, names: string[], kind: string) => { for (const n of names) assert.ok(n in tools, `${kind} lacks ${n}`); };
	it("a planned lesson, an unplanned teacher chat, the companion and the prober", () => {
		has(createTeacherTools(teacherCtx({ steps: [] })), ["course_map", "probe_next", "create_course"], "planned lesson");
		has(createTeacherTools(teacherCtx()), ["course_map", "probe_next", "create_course"], "unplanned teacher");
		has(companionTools({ calendar: async () => "", course: async () => "", concept: () => "", link: async () => ({ markdown: "" }), createCourse, moves: { courseMap, probeNext } } as never), ["course_map", "probe_next", "create_course"], "companion");
		has(createProberTools({ chatId: "c1", chatStore: store(), jobStore: { findJobByToolCallId: () => undefined }, spawn: () => undefined, deliver: () => undefined, courseMap, createCourse } as never), ["course_map", "create_course"], "prober");
	});
	it("the teacher's and the companion's probe_next is the scoped one (a scope, a decision, a course); the course check keeps its own", () => {
		const scoped = createTeacherTools(teacherCtx()).probe_next as { parameters: { properties: Record<string, unknown> } };
		for (const p of ["scope", "decided", "course"]) assert.ok(p in scoped.parameters.properties, p);
		const check = createProberTools({ chatId: "c1", chatStore: store(), jobStore: { findJobByToolCallId: () => undefined }, spawn: () => undefined, deliver: () => undefined, probeFolder: "cg" } as never).probe_next as { parameters: { properties: Record<string, unknown> } };
		assert.ok(!("decided" in check.parameters.properties));
	});
	it("the handler wires them for the companion, the teacher and the prober", () => {
		const handler = fs.readFileSync(path.join(ROOT, "src", "server", "chat-handler.ts"), "utf8");
		assert.equal(handler.match(/moves: moveWiring\(chatId/g)?.length, 2, "companion and teacher");
		assert.match(handler, /courseMap: courseMapWiring\(chatId\),\s*createCourse:/);
	});
});

describe("one principle, composed once; the text it replaced is gone", () => {
	const HEAD = "# Every turn: one principle, five moves";
	const count = (s: string, sub: string) => s.split(sub).length - 1;
	it("teacher, prober and companion carry the section exactly once; practice does not", () => {
		for (const agent of ["teacher", "prober", "companion"] as const) assert.equal(count(composeInstructions(agent), HEAD), 1, agent);
		assert.equal(count(composeInstructions("practice"), HEAD), 0);
		const doctrines = [planningDoctrine({}), runbookDoctrine({}), purposeDoctrine("study", {}), purposeDoctrine("ask", {})].join("\n");
		assert.equal(count(doctrines, HEAD), 0, "no conditional doctrine repeats it");
	});
	it("no prompt file keeps a deleted rule", () => {
		const dir = path.join(ROOT, "src", "agent");
		const md = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? md(path.join(d, e.name)) : e.name.endsWith(".md") ? [path.join(d, e.name)] : []);
		const all = md(dir).map((f) => [path.relative(dir, f), fs.readFileSync(f, "utf8")] as const);
		assert.ok(all.length > 20);
		assert.ok(!fs.existsSync(path.join(dir, "prompts", "purposes", "opening.md")));
		const gone = [
			/not a course overview/i, /no level check/i, /let their engagement show their level/i,
			/ask one short question about what they already know first/i, /opening doctrine governs/i,
			/no order and no required parts/i, /show no map: open on a concrete case/i, /once they accept/i,
			/is your first message: .*nothing before it/i, /how comfortable they are/i,
			/The lesson finds out what is wrong and what they hold/i, /usual next topic/i,
			/with little evidence, begin at the true start/i, /course overviews/i,
			/Say what you assumed/i, /starts with "I assumed"/i, /"level": "novice\|some\|strong"/,
		];
		for (const [rel, text] of all) for (const re of gone) assert.doesNotMatch(text, re, `${rel}: ${re}`);
	});
	it("code no longer asks for or prints a guess about them", () => {
		const read = (...p: string[]) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
		assert.doesNotMatch(read("src", "core", "plan-rules.ts"), /ASSUMED_LINE|assumedLine/);
		assert.doesNotMatch(read("src", "server", "course-setup", "index.ts"), /If that is wrong, tell me below/);
		assert.doesNotMatch(read("src", "server", "runbook-context.ts"), /nothing before it, no dates/);
	});
});

describe("the scoped probe (move 3): the course check's engine, scoped to what comes next", () => {
	const FOLDER = "cg-scope";
	const dir = path.join(PATHS.data, "exams", FOLDER);
	fs.mkdirSync(dir, { recursive: true });
	const skills = [
		{ id: "matrix", name: "matrix product", prerequisites: [] },
		{ id: "normals", name: "surface normals", prerequisites: ["matrix"] },
		{ id: "phong", name: "Phong shading", prerequisites: ["normals"] },
		{ id: "raster", name: "rasterisation", prerequisites: [] },
		{ id: "rays", name: "ray tracing", prerequisites: ["normals"] },
	];
	fs.writeFileSync(path.join(dir, "skill-map.json"), JSON.stringify({ version: 1, folder: FOLDER, draft: false, skills: skills.map((s) => ({ ...s, description: "", sources: [] })), updatedAt: "now" }));
	const solid = [{ id: "L1-1", level: 1 as const, text: "matrix product, shown in Linear Algebra", from: "Linear Algebra", unitIds: ["matrix"] }];
	it("asks only inside its scope, never a solid unit, and has no question budget", () => {
		const asked: string[] = [];
		let step = knowCheckStep(FOLDER, [], { scope: ["matrix", "normals", "phong"], ladder: solid, budget: 1 });
		for (let i = 0; i < 6 && !step.question.stop; i++) {
			const q = step.question as { unit: string };
			asked.push(q.unit);
			step = knowCheckStep(FOLDER, [], { scope: ["matrix", "normals", "phong"], ladder: solid, budget: 1, credits: [{ unit: q.unit, level: "explain", ok: true }] });
		}
		assert.ok(asked.length >= 1);
		for (const u of asked) assert.ok(["normals", "phong"].includes(u), `asked ${u} outside the scope or solid`);
		if (step.question.stop) assert.notEqual((step.question as { reason: string }).reason, "budget");
		assert.ok(asked.length > 1 || step.question.stop, "a budget of 1 did not stop it after one question");
	});
	it("a solid unit is what keeps it from being asked (the same scope without the ladder asks it)", () => {
		const copy = (f: string) => { fs.mkdirSync(path.join(PATHS.data, "exams", f), { recursive: true }); fs.copyFileSync(path.join(dir, "skill-map.json"), path.join(PATHS.data, "exams", f, "skill-map.json")); };
		copy("cg-solid-a"); copy("cg-solid-b");
		const open = knowCheckStep("cg-solid-a", [], { scope: ["matrix"] }).question as { stop: boolean; unit?: string };
		assert.equal(open.stop, false);
		assert.equal(open.unit, "matrix");
		assert.equal(knowCheckStep("cg-solid-b", [], { scope: ["matrix"], ladder: solid }).question.stop, true);
	});
	it("leaves the course check's own state as it was", () => {
		const F2 = "cg-scope-2";
		fs.mkdirSync(path.join(PATHS.data, "exams", F2), { recursive: true });
		fs.copyFileSync(path.join(dir, "skill-map.json"), path.join(PATHS.data, "exams", F2, "skill-map.json"));
		const check = knowCheckStep(F2, [], {});
		assert.equal(check.question.stop, false);
		const before = readAssessment(F2)!;
		knowCheckStep(F2, [], { scope: ["phong", "rays"] });
		const afterScoped = readAssessment(F2)!;
		assert.deepEqual(afterScoped.pending, before.pending, "the course check's pending question stays");
		assert.equal(afterScoped.done, before.done);
		assert.ok(afterScoped.scopePending && ["phong", "rays"].includes(afterScoped.scopePending.unit));
	});
});
