/**
 * E01: the context pack (DESIGN 9.4), pure. Fixture: the three fake-semester courses (semester-gold's concepts and
 * prerequisite pairs as the graph, a learner's notes and cross-course links beside them).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildContextPack, estimateTokens, PACK_BUDGET, recency, type PackInput } from "../src/core/context-pack.ts";
import { NOW, semesterMemory } from "./helpers/context-pack-fixture.ts";

const mem = semesterMemory();
const base = (over: Partial<PackInput> & Pick<PackInput, "session">): PackInput => ({
	purpose: "lesson", now: NOW, concepts: mem.concepts, notes: mem.notes, folderTitles: mem.folderTitles, ...over,
});
const mlSession = { concepts: ["gradient descent", "learning rate"], folder: "machine-learning", query: "Gradient descent and the learning rate" };
const controlSession = { concepts: ["stabilitet", "feedback"], folder: "reglerteknik", query: "Stability of a feedback loop" };

describe("context pack: what a lesson on gradient descent gets", () => {
	const pack = buildContextPack(base({ session: mlSession, brief: "Block: 13:00-13:45, 38 min left.\nCourse: Machine Learning." }));
	it("stays within the lesson budget and starts with the StudyFlow brief", () => {
		assert.ok(pack.tokens <= PACK_BUDGET.lesson, `${pack.tokens} tokens`);
		assert.ok(pack.text.includes("Block: 13:00-13:45, 38 min left."));
		assert.ok(pack.text.indexOf("Block:") < pack.text.indexOf("Their words"));
	});
	it("brings their own words about these concepts, and leaves out unrelated ones", () => {
		assert.match(pack.text, /walking down a valley in fog/);
		assert.match(pack.text, /Kalman gain is like a learning rate/);
		assert.doesNotMatch(pack.text, /Poisson counts how many buses/);
		assert.doesNotMatch(pack.text, /thermostat with an Arduino/);
	});
	it("always includes the open misconception on a session concept, and not a repaired one", () => {
		assert.match(pack.text, /bigger learning rate always trains faster/);
		assert.doesNotMatch(pack.text, /running the network backwards/);
	});
	it("bridges to the other courses: the step-size link to control, with its explanation", () => {
		const bridges = pack.items.filter((i) => i.part === "bridges");
		assert.ok(bridges.length >= 1 && bridges.length <= 3);
		assert.match(pack.text, /stability[\s\S]*too much loop gain/i);
		assert.match(bridges.map((b) => b.text).join("\n"), /Reglerteknik/);
	});
	it("never bridges to its own course, nor on a weak text guess", () => {
		for (const b of pack.items.filter((i) => i.part === "bridges")) assert.doesNotMatch(b.text, /"overfitting"|"cross validation"|"backpropagation"/, b.text);
		const ctl = buildContextPack(base({ session: controlSession }));
		assert.ok(!ctl.items.some((i) => i.part === "bridges" && /"backpropagation"/.test(i.text)), "a 0.4 text guess is not a true link");
	});
	it("ties in due reviews that touch today's topic, two or three at most", () => {
		const due = pack.items.filter((i) => i.part === "due");
		assert.ok(due.length >= 1 && due.length <= 3);
		assert.doesNotMatch(due.map((d) => d.text).join(""), /poisson/);
	});
	it("explains every item's score", () => {
		for (const i of pack.items) assert.ok(i.why.length > 0 && Number.isFinite(i.score));
	});
});

describe("context pack: the graph carries across courses", () => {
	it("a Reglerteknik session on poles reaches the ML and statistics notes through eigenvalue", () => {
		const p = buildContextPack(base({ session: { concepts: ["pol"], folder: "reglerteknik", query: "Poles of a system" } }));
		assert.match(p.text, /covariance matrix as a tilted ellipse/, "pol -> eigenvalue -> PCA -> covariance matrix is 3 hops: found by text-free graph distance");
		const bridge = p.items.filter((i) => i.part === "bridges").map((i) => i.text).join("\n");
		assert.match(bridge, /eigenvalue/);
	});
	it("the Swedish name finds the English notes (same-as costs no distance)", () => {
		const p = buildContextPack(base({ session: { concepts: ["egenvärde"], folder: "reglerteknik", query: "" } }));
		assert.match(p.text, /poler är som egenvärden/);
	});
	it("a closer concept outscores a distant one, all else equal", () => {
		const items = buildContextPack(base({ session: mlSession, purpose: "plan" })).items.filter((i) => i.part === "words");
		const near = items.find((i) => /valley in fog/.test(i.text))!;
		const far = items.find((i) => /tilted ellipse/.test(i.text));
		assert.ok(!far || near.score > far.score);
	});
	it("a note on no related concept can still surface through the words of the session title", () => {
		const p = buildContextPack(base({ session: { concepts: [], folder: "machine-learning", query: "memorising the exam, overfitting" }, notes: mem.notes }));
		assert.match(p.text, /memorising the exam/);
	});
});

describe("context pack: importance, recency, budgets", () => {
	it("recency halves every 14 days", () => {
		assert.equal(recency(0), 1);
		assert.ok(Math.abs(recency(14) - 0.5) < 1e-9);
		assert.ok(Math.abs(recency(28) - 0.25) < 1e-9);
	});
	it("an analogy ranks above a plain fact when both are as related and as recent", () => {
		const mk = (kind: string) => ({ kind, said: `thing ${kind}`, concepts: ["learning rate"], at: NOW.toISOString() });
		const p = buildContextPack(base({ session: { concepts: ["learning rate"] }, notes: [mk("known"), mk("analogy")] as never }));
		const words = p.items.filter((i) => i.part === "words");
		assert.match(words[0]!.text, /analogy/);
	});
	it("each purpose has its own budget and the pack fits it", () => {
		assert.deepEqual(PACK_BUDGET, { lesson: 2500, ask: 1200, checkin: 4000, plan: 6000 });
		let last = 0;
		for (const purpose of ["ask", "lesson", "checkin", "plan"] as const) {
			const p = buildContextPack(base({ session: mlSession, purpose }));
			assert.ok(p.tokens <= PACK_BUDGET[purpose], `${purpose}: ${p.tokens}`);
			assert.ok(p.tokens >= last || p.tokens > 100);
			last = p.tokens;
		}
	});
	it("a tiny budget drops the optional items but keeps the open misconception and the brief", () => {
		const p = buildContextPack(base({ session: mlSession, brief: "Block: 13:00.", budget: 120 }));
		assert.match(p.text, /bigger learning rate always trains faster/);
		assert.match(p.text, /Block: 13:00\./);
		assert.ok(p.dropped.length > 0);
	});
	it("2,000 notes cost no more than a handful", () => {
		const many = Array.from({ length: 2000 }, (_, i) => ({ kind: "framing", said: `note number ${i} about learning rate and gradient descent in some detail`, concepts: ["learning rate"], at: new Date(NOW.getTime() - i * 3_600_000).toISOString() }));
		const p = buildContextPack(base({ session: mlSession, notes: [...mem.notes, ...many] as never }));
		assert.ok(p.tokens <= PACK_BUDGET.lesson);
		assert.ok(p.items.filter((i) => i.part === "words").length <= 8);
	});
	it("is deterministic: input order does not change the text", () => {
		const a = buildContextPack(base({ session: mlSession }));
		const b = buildContextPack(base({ session: mlSession, notes: [...mem.notes].reverse(), concepts: [...mem.concepts].reverse() }));
		assert.equal(a.text, b.text);
		assert.equal(estimateTokens("abcd"), 1);
	});
});

describe("context pack: what the learner showed in this course minutes ago reaches a new session of it", () => {
	// A study path for one topic: no link path from it to the cache-line explanation the know-check just recorded.
	const concepts: PackInput["concepts"] = [
		{ name: "translation lookaside buffer", state: "learning", folders: ["perf"], links: [] },
		{ name: "cache line", state: "solid", folders: ["perf"], links: [] },
		{ name: "poisson", state: "solid", folders: ["stats"], links: [] },
	];
	const at = new Date(NOW.getTime() - 4 * 60_000).toISOString();
	const notes: PackInput["notes"] = [
		{ kind: "known", said: "Caches move whole 64-byte cache lines", concepts: ["cache line"], topic: "perf", held: "solid", at },
		{ kind: "known", said: "Poisson counts how many buses arrive", concepts: ["poisson"], topic: "stats", held: "solid", at },
	];
	const session = { concepts: ["translation lookaside buffer"], folder: "perf", query: "Path: translation lookaside buffer" };
	it("their own explanation of a neighbour in the same course is in the pack; another course's unrelated note is not", () => {
		const pack = buildContextPack({ purpose: "lesson", now: NOW, concepts, notes, session });
		assert.match(pack.text, /64-byte cache lines/);
		assert.doesNotMatch(pack.text, /buses arrive/);
	});
});

describe("context pack: their words are this course's, once each (live, 12 Nov: CG and MATRIS quotes in a Mobile Robotics lesson)", () => {
	const concepts = [
		{ name: "course relevance", state: "learning" as const, folders: ["mb"], links: [] },
		{ name: "publish subscribe", state: "learning" as const, folders: ["mb"], links: [] },
		{ name: "camera", state: "learning" as const, folders: ["cg", "mb"], links: [] },
		{ name: "mesh geometry", state: "learning" as const, folders: ["cg"], links: [] },
		{ name: "materials", state: "learning" as const, folders: ["cg"], links: [] },
		{ name: "error analysis", state: "learning" as const, folders: ["matris"], links: [] },
		{ name: "linear algebra", state: "learning" as const, folders: ["matris", "cg"], links: [{ other: "course relevance", how: "a stated link", type: "application" as const, source: "teacher" as const }] },
	];
	const at = "2026-11-12T13:46:01.523Z";
	const notes = [
		{ kind: "known", said: "you published things onto some topic and anyone is free to subscribe", concepts: ["publish subscribe"], at },
		// CG's note: one of its concepts ("camera") is also MB's, most are not.
		{ kind: "known", said: "the 3D object is like a set of points in 3D space", concepts: ["mesh geometry", "materials", "camera"], topic: "Computer Graphics", at },
		// MATRIS's note, split per verdict (two rows, one quote), sharing the word "course" with the session.
		{ kind: "known", said: "that course, I'm actually getting a 5, but honestly, it's a 3", concepts: ["error analysis"], course: "matris", held: "shaky" as const, at },
		{ kind: "known", said: "that course, I'm actually getting a 5, but honestly, it's a 3", concepts: ["linear algebra"], course: "matris", at },
	];
	const pack = (session: PackInput["session"]) => buildContextPack({ purpose: "lesson", now: new Date("2026-11-12T22:00:00Z"), concepts, notes, session, budget: 4000 });
	it("a note about another course is not quoted on a shared concept name or shared words; this course's is", () => {
		const p = pack({ concepts: ["course relevance"], folder: "mb", query: "Paper selection: is the course relevance clear" });
		const words = p.items.filter((i) => i.part === "words").map((i) => i.text).join("\n");
		assert.match(words, /published things onto some topic/);
		assert.doesNotMatch(words, /3D object/);
	});
	it("another course's note comes when a link ties it to the session, and a split note is quoted once", () => {
		const p = pack({ concepts: ["linear algebra"], folder: "mb", query: "Matrices in robotics" });
		const words = p.items.filter((i) => i.part === "words");
		const matris = words.filter((i) => /getting a 5/.test(i.text));
		assert.equal(matris.length, 1, words.map((w) => w.text).join("\n"));
		assert.match(matris[0]!.text, /error analysis/);
		assert.match(matris[0]!.text, /linear algebra/);
	});
});
