/**
 * Verify the estimates (user feedback, 7 Nov: "a way to verify that the estimates are right"; docs/design/one-learner-model.md 4.5,
 * Behaviour). Two simulated learners through every consumer switched to the learner model, read as the text each one hands on:
 *   the over-claimer says they know everything and shows nothing: never "solid", "held" or "never ask" anywhere, from claims alone;
 *   the under-claimer says nothing (or "new to me") and shows it in another course and in the check: that evidence counts everywhere,
 *   and nothing it showed is listed as having no evidence.
 * Consumers: the model itself, the course check's block, the course plan's evidence, the lesson planner's learner.md, the State
 * block's Uses, the runbook probe line, first contact, the silent-probe queue and the agenda's units; the teacher's context pack,
 * mind_search's connections, the companion's concept line and the course designer's list (step 5); the concept index's state as
 * practice, the concept map (and so Study next and the Concepts page) read it, and retention's p (step 6); the StudyFlow sync's
 * skills, the course page's "what the app knows", Today's "checked today" and the evidence tool's reply (step 7); the knowledge
 * graph's nodes as units and the colors the graph view draws them in (step 9); Profile's "What the app thinks you know" (step 10).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-model-sim-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
const { writeCourse, savePlan, getPlan } = await import("../src/store/folders.ts");
const { planFromLessons } = await import("../src/core/contracts/course-plan.ts");
const { observe } = await import("../src/store/observe.ts");
const { learnerModel } = await import("../src/server/learner-model.ts");
const { planEvidence } = await import("../src/server/course-setup/plan.ts");
const { buildEvidence } = await import("../src/server/lesson-plan/evidence.ts");
const { usesFor } = await import("../src/server/state-inputs.ts");
const { probeLineFor } = await import("../src/server/runbook-context.ts");
const { isFirstContact } = await import("../src/server/session-brief.ts");
const { mindTools } = await import("../src/agent/tools/mind.ts");
const { agendaFor } = await import("../src/server/agenda.ts");
const { conceptIndex } = await import("../src/server/learner-model.ts");
const { packForSession } = await import("../src/store/pack-input.ts");
const { connectionsFor } = await import("../src/store/concepts.ts");
const { plannerContext } = await import("../src/store/folders.ts");
const { conceptStateText } = await import("../src/server/companion.ts");
const { folderConcepts } = await import("../src/core/practice-concepts.ts");
const { assembleMap } = await import("../src/server/concept-map.ts");
const { retentionInputs } = await import("../src/server/retention.ts");
const { courseKnowledge, movedToday } = await import("../src/server/learner-model.ts");
const { finishSessionSync } = await import("../src/server/studyflow-sync.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const L = (id: string, title: string, requires: string[], concepts: string[]) => ({ id, title, requires, hours: "1", concepts, teaches: "x", experience: "Run: y", status: "todo" as const });
const G = writeCourse({ title: "Graphics", goal: "pass", hoursPerDay: 2, why: "x", plan: "g1 | Vectors | none | 1 | dot product | x | Run: y\ng2 | Projection | g1 | 1 | projection | x | Run: y" });
const LIN = writeCourse({ title: "Linear Algebra", goal: "pass", hoursPerDay: 2, why: "x", plan: "a1 | Dot product | none | 1 | dot product | x | Run: y" });
for (const [slug, title, lessons] of [[G, "Graphics", [L("g1", "Vectors", [], ["dot product"]), L("g2", "Projection", ["g1"], ["projection"])]], [LIN, "Linear Algebra", [L("a1", "Dot product", [], ["dot product"])]]] as const) {
	const plan = planFromLessons({ slug, title, lessons: [...lessons] });
	if (plan.modules[1]) plan.modules[1].skills[0]!.requires = [plan.modules[0]!.skills[0]!.id];
	savePlan(slug, plan);
}
// Linear Algebra's check works over a skill map; its unit "Dot product" is the same idea as the concept the graphics lessons use.
fs.mkdirSync(path.join(PATHS.data, "exams", LIN), { recursive: true });
fs.writeFileSync(path.join(PATHS.data, "exams", LIN, "skill-map.json"), JSON.stringify({ version: 1, folder: LIN, draft: false, updatedAt: "now", skills: [{ id: "dot-product", name: "Dot product", description: "", prerequisites: [], sources: [] }] }));

// The knowledge graph: a node the tutor said in a session on dot product, one the tutor said that nothing else knows, and one from
// their own imported notes.
const { LEDGER_FILES } = await import("../config.ts");
fs.mkdirSync(path.dirname(LEDGER_FILES.nodes), { recursive: true });
const node = (id: string, name: string, chatId: string) => ({ id, name, statement: `${name} is a thing.`, aliases: [], createdAt: "2026-11-10T10:00:00.000Z", provenance: [{ chatId, messageId: "m1" }] });
fs.writeFileSync(LEDGER_FILES.nodes, [node("n_dot", "Dot product", "c1"), node("n_hom", "Homogeneous coordinates", "c1"), node("n_ras", "Rasterization", "src_notes")].map((n) => JSON.stringify(n)).join("\n") + "\n");
const { graphLevels, knownView } = await import("../src/server/learner-model.ts");

const gSkills = () => getPlan(G)!.modules.flatMap((m) => m.skills.map((s) => s.id));
const step = { id: "s1", check: { items: [{ probes: ["dot product"] }] } };
const rb = { steps: [step], lesson: { skills: [] } } as never;
const noProbe = async () => ({ ok: false, out: "" });

/** Every consumer's text for the graphics course, lesson g2 (it rests on dot product). */
async function texts() {
	const model = learnerModel();
	const learnerMd = fs.readFileSync(path.join((await buildEvidence({ course: G, lesson: getPlan(G)!.modules[1]!.id, title: "Projection", topic: "projection", probe: noProbe as never, searchRoots: [] })).dir, "learner.md"), "utf8");
	return {
		model,
		units: [...gSkills().map((id) => model.unit(G, id)), ...model.about(["dot product", "projection"], G), model.unit(LIN, "dot-product")],
		ladder: model.ladder(G).block,
		ladderLin: model.ladder(LIN),
		// As course-setup's plan stage hands it over: the model's block beside the course's own evidence.
		plan: planEvidence(G, { others: model.ladder(G).block }),
		learnerMd,
		uses: usesFor({ folder: G, lesson: "g2", concepts: ["projection"] }, [], null, undefined),
		probeLine: probeLineFor(G, rb, "s1") ?? "",
		first: isFirstContact({ folder: G, lesson: "g2", concepts: ["projection"], purpose: "lesson", title: "Projection", messages: [] } as never, { sessions: [] }),
		queue: model.claimedNotShown({ folder: G, concepts: ["dot product", "projection"] }, 6),
		agenda: await agendaFor({ folder: G, lesson: "g1", purpose: "lesson", title: "Vectors" }, { sessions: [], log: false }),
		pack: packForSession({ folder: G, lesson: "g2", title: "Projection" }, conceptIndex([]), "lesson", { concepts: ["dot product", "projection"] }).text,
		connections: connectionsFor(["dot product"], { folder: G }, conceptIndex([])).join("\n"),
		designer: plannerContext(conceptIndex([]), "numpy"),
		companion: conceptStateText("dot product"),
		practice: folderConcepts(conceptIndex([]).values(), G).find((c) => c.name === "dot product")?.state,
		map: assembleMap([...conceptIndex([]).values()], null, {}, {}).nodes.find((n) => n.id === "dot product")?.state,
		retention: retentionInputs(conceptIndex([])).find((i) => i.name === "dot product"),
		courseG: courseKnowledge(G), courseLin: courseKnowledge(LIN),
		moved: movedToday(new Date()),
		sync: await finishSessionSync({ folder: G, minutes: 30, sessionId: `sim-${Date.now()}-${Math.random()}` }),
		gRecords: learnerModel().records(G),
		graph: graphLevels(),
		profile: knownView([]).courses,
	};
}

function reset(): void {
	for (const d of ["learner", "mind"]) fs.rmSync(path.join(PATHS.data, d), { recursive: true, force: true });
}

describe("the over-claimer: claims everything, shows nothing", () => {
	it("is never solid, held or 'never ask' in any consumer, from claims alone", async () => {
		reset();
		const claim = (folder: string, unit: string, i: number) => observe({ item: `claim:${i}`, source: "self-report", kind: "free", correct: true, level: "apply", targets: [{ folder, unit, role: "primary", weight: 0.39 }] });
		let i = 0;
		for (const id of gSkills()) claim(G, id, i++);
		claim("@concept", "dot product", i++);
		claim("@concept", "projection", i++);
		claim(LIN, "dot-product", i++);
		// And in a chat, with no question asked: "I know dot products and projection really well".
		await mindTools({ chatId: "over", chatStore: { getChat: () => ({ messages: [{ role: "user", content: "I know dot products and projection really well", timestamp: 1 }] }) } as never }).mind_note!.execute("n", { kind: "known", said: "I know dot products and projection really well", means: "claims both", concepts: "dot product, projection", topic: "Graphics" } as never);
		const t = await texts();
		for (const k of t.units) {
			assert.notEqual(k.level, "solid", `${k.id}: ${k.why}`);
			assert.notEqual(k.ask, "never", k.id);
			assert.ok(!k.shown, k.id);
		}
		assert.ok(t.units.some((k) => k.level === "claim"));
		assert.doesNotMatch(t.ladder, /Level 1: SOLID|: SOLID,/);
		assert.equal(t.ladderLin.items.filter((x) => x.level === 1).length, 0);
		assert.doesNotMatch(t.plan, /\nSolid:/);
		assert.match(t.learnerMd, /# Prerequisites already shown[^\n]*\n- none/);
		assert.doesNotMatch(t.learnerMd, /: solid/);
		assert.match(t.learnerMd, /# Claimed to know, never shown[^\n]*\n- [^n]/);
		assert.ok(t.uses.every((u) => u.tag !== "held"), JSON.stringify(t.uses));
		assert.ok(t.uses.some((u) => u.name === "dot product" && u.tag === "said, not shown"), JSON.stringify(t.uses));
		assert.doesNotMatch(t.probeLine, /already held/);
		assert.match(t.probeLine, /dot product \(claimed, not shown\)/);
		assert.match(t.plan, /: CLAIM, they said/);
		assert.deepEqual(t.first.held, []);
		assert.ok(t.queue.length > 0, "their claims are queued for a quiet probe");
		assert.match(t.agenda!.text, /probe use dot product[^\n]*no evidence yet/, "a claim is no evidence for the agenda");
		// Step 5: the teacher's pack, mind_search, the companion and the course designer.
		assert.match(t.pack, /- dot product \(said, not shown: they said/, t.pack);
		assert.doesNotMatch(t.pack, /dot product \(held|they hold it: held/);
		assert.match(t.connections, /dot product \(said, not shown/);
		assert.match(t.designer, /dot product \(said, not shown\)/);
		assert.doesNotMatch(t.designer, /\(held\)/);
		assert.match(t.companion, /What the app knows: said, not shown/);
		assert.notEqual(conceptIndex([]).get("dot product")?.state, "solid");
		assert.equal(conceptIndex([]).get("dot product")?.known?.level, "claim");
		// Step 6: practice, the map (Study next and the Concepts page read the same index) and retention.
		assert.notEqual(t.practice, "solid");
		assert.notEqual(t.map, "solid");
		assert.ok(!t.retention || (t.retention.p < 0.5 && !t.retention.evidenced), JSON.stringify(t.retention));
		// Step 7: StudyFlow gets no progress from claims, the course page says only their word, Today counts nothing checked.
		assert.equal(t.sync.earnedMin, 0);
		assert.ok(Object.values(t.gRecords).every((r) => !r.mastered && r.p < 0.2 && r.evidence.length === 0), JSON.stringify(t.gRecords));
		assert.equal(t.courseG, "claimed");
		assert.equal(t.courseLin, "claimed");
		assert.equal(t.moved.checked, 0);
		// Step 9: a graph node is never familiar on its own; claimed through its concept it is a claim, never solid.
		assert.equal(t.graph.n_dot, "claim");
		assert.equal(t.graph.n_hom, "unknown", "met in a session, never judged");
		assert.equal(t.graph.n_ras, "claim", "from their own notes: said");
		// Step 10: Profile says only said, never solid, with the plain why, and offers the check.
		const ideas = t.profile.flatMap((c) => c.ideas);
		assert.ok(ideas.length > 0);
		assert.ok(ideas.every((i) => i.level !== "solid"), JSON.stringify(ideas));
		const dot = ideas.find((i) => i.name.toLowerCase() === "dot product")!;
		assert.equal(dot.levelWords, "only said");
		assert.match(dot.why, /^you said so, not shown yet/);
		assert.match(dot.check, /I think that's wrong\. Check it with one or two short questions/);
	});
});

describe("the under-claimer: says nothing, shows it elsewhere", () => {
	it("what they showed counts in every consumer, and is not asked again", async () => {
		reset();
		// "New to me" on dot product, then three right answers in Linear Algebra's check and a right answer on graphics' first skill.
		observe({ item: "claim:new", source: "self-report", kind: "free", correct: false, targets: [{ folder: "@concept", unit: "dot product", role: "primary", weight: 0.39 }] });
		for (const n of [1, 2, 3]) observe({ item: `kc:lin:${n}`, source: "probe", kind: "free", correct: true, level: "explain", targets: [{ folder: LIN, unit: "dot-product", role: "primary", weight: 1 }] });
		const t = await texts();
		const lin = t.model.unit(LIN, "dot-product");
		assert.equal(lin.level, "solid");
		const dot = t.model.about(["dot product"], G)[0]!;
		assert.equal(dot.level, "solid", dot.why);
		assert.equal(dot.ask, "never");
		assert.match(dot.why, /Linear Algebra/);
		// The graphics skill that uses dot product: familiar, not unknown (one light question, never "no evidence").
		const g1 = t.model.unit(G, gSkills()[0]!);
		assert.equal(g1.level, "familiar", g1.why);
		assert.notEqual(g1.ask, "yes");
		assert.match(t.ladder, /Level 1: SOLID[\s\S]*Dot product/);
		assert.match(t.learnerMd, /# Prerequisites already shown[^\n]*\n- [^n][\s\S]*Linear Algebra/);
		assert.doesNotMatch(t.learnerMd.split("# Prerequisites with no evidence anywhere")[1]!.split("\n#")[0]!, /dot product/);
		assert.ok(t.uses.some((u) => u.name === "dot product" && u.tag === "held"), JSON.stringify(t.uses));
		assert.match(t.probeLine, /dot product \(already held/);
		assert.ok(t.first.held.some((h) => h.concept === "dot product" && /Linear Algebra/.test(h.course)), JSON.stringify(t.first));
		assert.ok(!t.queue.includes("dot product"), "a modest learner is never queued for what they showed");
		assert.ok(t.agenda, "the agenda is built");
		assert.doesNotMatch(t.agenda!.text, /use dot product[^\n]*no evidence yet/, t.agenda!.text);
		// Step 5: what they showed in Linear Algebra is held in the teacher's pack, mind_search, the companion and the course designer.
		assert.match(t.pack, /- dot product \(held: [^)]*Linear Algebra/, t.pack);
		assert.match(t.connections, /dot product \(held: /);
		assert.match(t.designer, /dot product \(held\)/);
		assert.match(t.companion, /What the app knows: held \([^)]*Linear Algebra/);
		assert.equal(conceptIndex([]).get("dot product")?.state, "solid");
		// Step 6: practice, the map and retention see it held.
		assert.equal(t.practice, "solid");
		assert.equal(t.map, "solid");
		assert.ok(t.retention && t.retention.p > 0.8 && t.retention.evidenced, JSON.stringify(t.retention));
		// Step 7: the course page says shown (here and from Linear Algebra), Today counts the answers.
		assert.equal(t.courseLin, "shown");
		assert.equal(t.courseG, "shown");
		assert.ok(t.moved.checked >= 1 && t.moved.strengthened >= 1, JSON.stringify(t.moved));
		// Step 9: the graph's node is the concept they showed in Linear Algebra: solid; the others are what they are.
		assert.equal(t.graph.n_dot, "solid");
		assert.equal(t.graph.n_hom, "unknown");
		assert.equal(t.graph.n_ras, "claim");
		// Step 10: Profile says solid, and why in their words.
		const linView = t.profile.find((c) => c.slug === LIN)!;
		const dp = linView.ideas.find((i) => i.id === "dot-product")!;
		assert.equal(dp.levelWords, "solid");
		assert.match(dp.why, /^you answered 3 of 3 right on \d{1,2} [A-Z][a-z]{2}/);
		assert.equal(dp.asks, "It won't ask you about this.");
	});
});
