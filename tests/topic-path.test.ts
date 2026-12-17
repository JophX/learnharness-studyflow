/**
 * The one topic path (12 Nov core audit, findings 1 and 2). User feedback: "this app was mainly created so I can actually dive deep
 * in some topics and create courses about it". A topic of their own reaches the same lesson planner as a course lesson, with
 * where it came from (seed.md), their own projects (projects.md) and a research pass whose addresses the plan may cite.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-path-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { topicSeed, PASSAGE_MIN } = await import("../src/core/topic-seed.ts");
const { projectSources, projectHits, projectsEvidence, topicTerms } = await import("../src/server/lesson-plan/projects.ts");
const { researchTools, researchToolsLine, newResearchLog, researchNotes, FETCH_CHARS } = await import("../src/server/lesson-plan/research.ts");
const { buildEvidence } = await import("../src/server/lesson-plan/evidence.ts");
const { onTopicPath, TOPIC_HOME } = await import("../src/server/lesson-plan/topic-path.ts");
const { lessonPlanPrompt } = await import("../src/server/lesson-plan/index.ts");
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const T = await import("../src/server/lesson-plan/triggers.ts");
const { startStudying, TOPIC_PLAN_WAIT_MS } = await import("../src/server/start-studying.ts");
const { START_STUDYING_ACK } = await import("../src/core/start-studying.ts");
after(() => { T.setPlannerForTests(); fs.rmSync(DATA, { recursive: true, force: true }); });

/** A project of theirs: a tracker that names the topic, a training script, and noise. */
function project(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-proj-"));
	fs.mkdirSync(path.join(root, ".git")); // a repository root (not a real one: the files are found by the walk)
	fs.mkdirSync(path.join(root, "docs", "review"), { recursive: true });
	fs.mkdirSync(path.join(root, "bot"), { recursive: true });
	fs.mkdirSync(path.join(root, "node_modules", "x"), { recursive: true });
	fs.writeFileSync(path.join(root, "docs", "review", "TRACKER.md"), "# Tracker\n| 4.0 | Imitation | done |\n| 4.1a | Payoff matrix of scripted families | DONE: transitive ladder |\n");
	fs.writeFileSync(path.join(root, "bot", "imitate.py"), "# Zero Hour bot training\ndef train():\n    pass\n");
	fs.writeFileSync(path.join(root, "bot", "copy_imitate.py"), "# Zero Hour bot training\ndef train():\n    pass\n");
	fs.writeFileSync(path.join(root, "node_modules", "x", "payoff.md"), "payoff matrix payoff matrix\n");
	for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(root, "bot", `util${i}.py`), "# Zero Hour helpers\n");
	return root;
}
const PROJECT = project();
fs.mkdirSync(path.join(DATA, "mind"), { recursive: true });
fs.writeFileSync(path.join(DATA, "mind", "notes.jsonl"), `${JSON.stringify({ kind: "known", said: "I train an imitation learning bot for Zero Hour", means: `Their bot's code is at ${path.join(PROJECT, "bot")}. When a lesson touches what the bot does, read it there and quote file and line.`, concepts: "WarRoom-Net, imitate.py" })}\n`);

describe("where a topic came from (seed.md)", () => {
	it("keeps the passage they pasted whole, their words, the lesson's detours, and the talk newest last", () => {
		const passage = `Soft actor-critic maximises the expected return plus the entropy of the policy. ${"The temperature alpha trades them off. ".repeat(12)}`;
		assert.ok(passage.length >= PASSAGE_MIN);
		const seed = topicSeed({
			topic: "SAC", focus: "I want to understand the entropy term", chatTitle: "Screening MB papers", chatId: "c1",
			lines: [{ who: "learner", text: "ok" }, { who: "learner", text: passage }, { who: "tutor", text: "The equations are the only part beyond you." }, { who: "learner", text: "i want to understand them" }],
			detours: [{ note: "Went into the entropy term with their bot's exploration as the case." }],
		})!;
		assert.equal(seed.chat, "c1");
		assert.match(seed.text, /Screening MB papers/);
		assert.match(seed.text, /I want to understand the entropy term/);
		assert.match(seed.text, /entropy term with their bot's exploration/);
		assert.ok(seed.text.includes(passage.trim()), "the passage is kept whole");
		assert.ok(seed.text.indexOf("Tutor: The equations") < seed.text.indexOf("Learner: i want to understand them"), "newest last");
	});
	it("is nothing when there is nothing beyond the topic", () => {
		assert.equal(topicSeed({ topic: "x" }), undefined);
	});
});

describe("their own projects (projects.md)", () => {
	it("finds the project from what they told the app, widened past the folder named, and nothing else", () => {
		const src = projectSources(DATA);
		assert.equal(src.length, 1);
		assert.equal(src[0]!.root, PROJECT); // the note names its bot folder; the project is the repository around it
		assert.match(src[0]!.about, /imitation learning bot/);
	});
	it("an explicit list adds a project, and a repository root is found from a path inside it", () => {
		const repo = fs.mkdtempSync(path.join(os.tmpdir(), "lh-repo-"));
		fs.mkdirSync(path.join(repo, ".git"));
		fs.mkdirSync(path.join(repo, "src", "deep"), { recursive: true });
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-data-"));
		fs.mkdirSync(path.join(dir, "learner"), { recursive: true });
		fs.writeFileSync(path.join(dir, "learner", "projects.json"), JSON.stringify([{ name: "Thesis", path: path.join(repo, "src", "deep"), about: "my thesis code" }]));
		const src = projectSources(dir);
		assert.deepEqual(src.map((s) => [s.name, s.root, s.about]), [["Thesis", repo, "my thesis code"]]);
	});
	it("lists the file and line that carry the topic; skips node_modules, copies, and the words that only name the project", () => {
		const src = [{ name: "WarRoom", root: PROJECT, about: "I train an imitation learning bot for Zero Hour" }];
		const [hit] = projectHits(src, "what is payoff matrix, i am training a bot to play zero hour");
		assert.equal(hit!.touched, true);
		assert.equal(hit!.files[0]!.path, path.join(PROJECT, "docs", "review", "TRACKER.md"));
		assert.deepEqual(hit!.files[0]!.lines.map((l) => l.n), [3]);
		assert.ok(!hit!.files.some((f) => /node_modules/.test(f.path)));
		assert.ok(!hit!.files.some((f) => /util\d\.py|imitate/.test(f.path)), "'zero hour' names the project, not where the topic is");
		const ev = projectsEvidence("payoff matrix", src);
		assert.match(ev.md, /TRACKER\.md/);
		assert.match(ev.md, /line 3: \| 4\.1a \| Payoff matrix/);
		assert.ok(ev.paths.includes(path.join(PROJECT, "docs", "review", "TRACKER.md")));
		assert.deepEqual(ev.touched, ["WarRoom"]);
	});
	it("a topic the project does not carry is said plainly, and gives no paths beyond the root", () => {
		const ev = projectsEvidence("rasterizer triangle coverage", [{ name: "WarRoom", root: PROJECT, about: "a bot" }]);
		assert.match(ev.md, /does not seem to touch it/);
		assert.deepEqual(ev.touched, []);
		assert.deepEqual(ev.paths, [PROJECT]);
	});
	it("terms: no filler, phrases of two content words", () => {
		const t = topicTerms("i kinda want a course on ai where i read papers");
		assert.ok(!t.words.includes("want") && !t.words.includes("course"));
		assert.ok(t.words.includes("papers"));
	});
});

describe("the research pass", () => {
	const fake = { search: async (q: string) => [{ title: `Paper on ${q}`, url: "https://arxiv.org/abs/1801.01290", snippet: "Soft Actor-Critic" }] };
	it("every address a search returns or a page read is kept, may be cited, and goes to research.md", async () => {
		const file = path.join(DATA, "research.md");
		const log = newResearchLog(file);
		const tools = researchTools(log, () => fake as never);
		await tools.web_search!.execute("t1", { query: "soft actor critic" }, undefined as never);
		assert.deepEqual(log.urls, ["https://arxiv.org/abs/1801.01290"]);
		assert.match(fs.readFileSync(file, "utf8"), /Searched: soft actor critic[\s\S]*arxiv\.org\/abs\/1801\.01290/);
		assert.match(researchNotes(log), /cite only these addresses/);
	});
	it("a failed read adds no address; a long page is cut for planning", async () => {
		const log = newResearchLog();
		const tools = researchTools(log, () => null);
		const bad = await tools.web_fetch!.execute("t2", { url: "not a url" }, undefined as never);
		assert.match(JSON.stringify(bad), /web_fetch failed/);
		assert.deepEqual(log.urls, []);
		assert.ok(FETCH_CHARS > 5000);
	});
	it("with no search engine set up, web_search is not offered and the prompt names only web_fetch (opening policy item 11)", () => {
		const none = researchTools(newResearchLog(), () => null);
		assert.equal(none.web_search, undefined);
		assert.ok(none.web_fetch);
		assert.doesNotMatch(researchToolsLine(() => null), /web_search/);
		assert.match(researchToolsLine(() => null), /no search engine is set up/);
		assert.equal(researchToolsLine(() => fake as never), "web_search and web_fetch");
		assert.ok(researchTools(newResearchLog(), () => fake as never).web_search);
	});
});

describe("the planner's evidence on the topic path", () => {
	it("a topic of no course: seed.md, projects.md, research.md, the topic doctrine, and a shared list of citable addresses", async () => {
		const seed = topicSeed({ topic: "Payoff matrix", focus: "what is payoff matrix, i am training a bot to play zero hour", chatTitle: "Payoff matrix" })!;
		const pack = await buildEvidence({ course: TOPIC_HOME, lesson: "t-payoff-matrix", title: "Payoff matrix", topic: "payoff matrix", origin: seed, probe: async () => ({ ok: false, out: "" }) });
		for (const f of ["seed.md", "projects.md", "research.md"]) assert.ok(fs.existsSync(path.join(pack.dir, f)), f);
		assert.match(fs.readFileSync(path.join(pack.dir, "seed.md"), "utf8"), /training a bot to play zero hour/);
		assert.match(fs.readFileSync(path.join(pack.dir, "projects.md"), "utf8"), /TRACKER\.md/);
		assert.ok(pack.research);
		assert.match(pack.digest, /You have (web_search and web_fetch|web_fetch \(no search engine is set up)/);
		pack.research!.urls.push("https://example.org/found");
		assert.ok(pack.evidence.urls.includes("https://example.org/found"), "what research finds may be cited");
		assert.ok(pack.evidence.paths.includes(path.join(PROJECT, "docs", "review", "TRACKER.md")));
	});
	it("a real course's lesson keeps its own evidence: no seed, no research", async () => {
		const slug = folders.writeCourse({ title: "Graphics", goal: "pass", hoursPerDay: 1, why: "x", plan: "l1 | Pipeline | none | 1 | vertex shader | x | Run: y" });
		folders.updateFolderMeta(slug, { studyflowCourse: "CG1" });
		const pack = await buildEvidence({ course: slug, lesson: "l1", title: "Pipeline", topic: "pipeline", probe: async () => ({ ok: false, out: "" }) });
		assert.equal(pack.research, undefined);
		assert.ok(!fs.existsSync(path.join(pack.dir, "seed.md")));
	});
	it("which lessons are on the path: no course, an own folder, a deep-dive course; not a StudyFlow course", () => {
		assert.equal(onTopicPath(TOPIC_HOME, null, null), true);
		assert.equal(onTopicPath("x", { slug: "x", kind: "topic" }, null), true);
		assert.equal(onTopicPath("x", { slug: "x", kind: "course" }, { kind: "deep-dive" }), true);
		assert.equal(onTopicPath("x", { slug: "x", kind: "topic", studyflowCourse: "CG1" }, null), false);
		assert.equal(onTopicPath("x", { slug: "x", kind: "course" }, { kind: "course" }), false);
	});
	it("the topic doctrine is added to the planner's prompt only on the path", () => {
		assert.match(lessonPlanPrompt({}, true), /## A topic of their own/);
		assert.doesNotMatch(lessonPlanPrompt({}, false), /## A topic of their own/);
	});
});

describe("the home box: a topic of no course goes to the planner", () => {
	it("pins the plan under TOPIC_HOME, hands the planner the chat it came from, and never waits for it (12 Nov: the first reply needs no plan)", async () => {
		const asked: Record<string, unknown>[] = [];
		let release!: () => void;
		const gate = new Promise<void>((r) => { release = r; });
		T.setPlannerForTests(async (req) => { asked.push(req as never); await gate; return { status: "failed", error: "test", problems: [], attempts: 1 }; });
		const chat = chatStore.createChat("What is a payoff matrix?", "companion");
		chatStore.saveMessages(chat.id, [{ role: "user", content: "what is payoff matrix, i am trainin ga bot to play zero hour", timestamp: 1 } as never]);
		const queued: unknown[] = [];
		const r = startStudying(chat.id, { topic: "Payoff matrix" }, { now: new Date(), connected: true, stale: false, blocks: [], work: [], studied: [], courses: [], recent: [] }, ((s: unknown) => void queued.push(s)) as never);
		assert.deepEqual(r, { text: START_STUDYING_ACK });
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.folder, undefined);
		assert.equal(rec.planCourse, TOPIC_HOME);
		assert.equal(rec.planLesson, "t-payoff-matrix");
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(T.waitingForPlan(chat.id), false);
		assert.equal(queued.length, 1, "the first reply starts at once; the plan is taken when it lands");
		assert.equal(asked[0]!.course, TOPIC_HOME);
		assert.match(String((asked[0]!.origin as { text: string }).text), /trainin ga bot to play zero hour/);
		release();
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(queued.length, 1, "a failed plan changes nothing: the lesson already started, once");
		assert.equal(TOPIC_PLAN_WAIT_MS, 0);
	});
});

describe("going deeper, and a topic growing into a course", () => {
	it("the runbook doctrine goes deeper in the lesson, records it as a detour, offers the course, and comes back", () => {
		const doc = fs.readFileSync("src/agent/prompts/teacher/15-runbook.md", "utf8");
		assert.doesNotMatch(doc, /at most three sentences/);
		assert.match(doc, /never "that is beyond you"/);
		assert.match(doc, /`runbook_patch` detour/);
		assert.match(doc, /`create_course`/);
		assert.match(doc, /the task resumes/);
		assert.match(doc, /Room to explore sets how long/);
	});
	it("a topic of no course, or a folder of their own, may be offered as a course at its natural end; a course is not", async () => {
		const { topicCourseOffer } = await import("../src/server/context-pack.ts");
		assert.match(topicCourseOffer({ kind: "teach", planCourse: TOPIC_HOME } as never) ?? "", /never before/);
		const own = folders.ensureFolder("Zero Hour bot");
		assert.match(topicCourseOffer({ kind: "teach", folder: own } as never) ?? "", /create_course/);
		const course = folders.writeCourse({ title: "Robotics", goal: "pass", hoursPerDay: 1, why: "x", plan: "l1 | ROS | none | 1 | topics | x | Run: y" });
		assert.equal(topicCourseOffer({ kind: "teach", folder: course } as never), undefined);
		assert.equal(topicCourseOffer({ kind: "companion", planCourse: TOPIC_HOME } as never), undefined);
		assert.equal(topicCourseOffer({ kind: "teach" } as never), undefined);
	});
});
