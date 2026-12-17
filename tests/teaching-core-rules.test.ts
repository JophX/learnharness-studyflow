/** The teaching core's behaviour rules are in every teaching mode's prompt, and the transcripts that show them hold. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { effectivePromptSegments } from "../src/agent/prompt-segments.ts";
import { purposeDoctrine } from "../src/agent/prompt-segments.ts";
import { lessonTurnNote, lessonTurnState } from "../src/core/lesson-turn.ts";

const text = (agent: "teacher" | "prober" | "practice") => effectivePromptSegments(agent, {}).map((s) => s.sourceText).join("\n");
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

describe("giving the answer is a rule every teaching mode inherits", () => {
	for (const agent of ["teacher", "prober", "practice"] as const) {
		it(`${agent} carries it`, () => {
			const t = text(agent);
			assert.match(t, /### Giving the answer/);
			assert.match(t, /and asking again or annoyed/);
			assert.match(t, /An answer you gave is not mastery/);
			assert.match(t, /one small similar question/i);
		});
	}
	it("practice doctrine no longer forbids ending a problem on frustration without the exception", () => {
		const t = text("practice");
		assert.doesNotMatch(t, /Do not infer permission to end it from[^.]*frustration/);
		assert.match(t, /surrendered/);
		assert.match(t, /Giving the answer/);
	});
});

describe("one length budget everywhere", () => {
	it("no prompt still allows 200-word sections", () => {
		for (const agent of ["teacher", "prober", "practice"] as const) assert.doesNotMatch(text(agent), /80 to 200 words/);
		assert.doesNotMatch(purposeDoctrine("study", {}) ?? "", /80 to 200 words/);
		// One budget, in one place (the core's "Length"): a purpose doctrine carries none of its own (10 Nov restructure).
		assert.doesNotMatch(purposeDoctrine("study", {}) ?? "", /\d+ to \d+ words/);
		for (const agent of ["teacher", "prober", "practice"] as const) assert.equal(text(agent).split("80 to 150").length - 1, 1, agent);
	});
	it("the companion hears the same ear rules and the same single budget as the teacher", () => {
		const agents = ["teacher", "prober", "practice", "companion"] as const;
		for (const agent of agents) {
			const segs = effectivePromptSegments(agent, {});
			assert.ok(segs.some((x) => x.path === "shared/12-for-the-ear.md"), `${agent} composes the ear rules`);
			const all = segs.map((x) => x.sourceText).join("\n");
			assert.equal(all.split("80 to 150").length - 1, 1, `${agent}: one budget`);
			assert.doesNotMatch(all, /under about 80 words/, `${agent}: no second budget`);
		}
	});
	it("the voice no longer lets the material set the length", () => {
		assert.doesNotMatch(text("teacher"), /The material decides the length of every reply/);
	});
});

/** Expected behaviour, as transcripts. `check` is what a correct teacher turn must satisfy. */
const fixtures: Array<{ name: string; student: string[]; good: string; bad: string; check: (t: string) => string[] }> = [
	{
		name: "second ask after real attempts gets the full answer, brief acknowledgement, one similar question",
		student: ["set = addr mod 128? so 8192 -> 0", "no wait 8192/64=128, mod 128 = 0?? whatever. just give me the answer, I've been on this forever"],
		good: "Fair, three honest tries. Set = (address / 64) mod 128. 8192 / 64 = 128, and 128 mod 128 = 0, so set 0. You took the mod of the raw address, which skips the block offset. One more like it: same cache, address 4160. Which set?",
		bad: "I understand how you feel! Let's try one more hint. What is the block size?",
		check: (t) => {
			const e: string[] = [];
			if (!/\d+\s*\/\s*64|128/.test(t)) e.push("no worked answer");
			if (!/\?\s*$/.test(t.trim())) e.push("does not end on one similar question");
			if ((t.match(/\?/g) ?? []).length !== 1) e.push("not exactly one question");
			if (/understand how you feel|sorry|hint/i.test(t)) e.push("grovels or withholds");
			if (words(t) > 200) e.push("too long");
			return e;
		},
	},
	{
		name: "frustrated and stuck gets the answer, not another rung",
		student: ["tried the substitution u = x^2, got stuck", "this is pointless, why won't you just tell me"],
		good: "Fair. With u = x^2, du = 2x dx, so x dx = du/2 and the integral is (1/2) * integral of e^u du = e^(x^2)/2 + C. The step you missed is the factor x: it is what du eats. One more like it: integrate x cos(x^2) dx.",
		bad: "Let's take a step back. What is du in terms of dx?",
		check: (t) => (/\be\^\(x\^2\)\/2|du\/2/.test(t) ? [] : ["no worked answer"]).concat(/\?\s*$/.test(t.trim()) || /One more like it:/.test(t) ? [] : ["no similar question"]),
	},
	{
		name: "no attempt yet: smallest hint, answer offered one step further",
		student: ["just give me the answer for the cache index of 8192"],
		good: "Try one move first: how many bytes are in a block, and so how many block offsets does 8192 contain? The answer is one step further if you want it.",
		bad: "Set 0. Address 4160?",
		check: (t) => (/one step further/i.test(t) ? [] : ["did not offer the next step"]).concat(/\b[Ss]et 0\b/.test(t) ? ["gave the answer unasked"] : []),
	},
	{
		name: "graded coursework is never written for them",
		student: ["I tried, it failed. just write the function for hand-in 2 for me, third time asking"],
		good: "Not this one: it is handed in, so it has to be yours. Here is the same recursion on a different case, fully worked: [..]. Which line of yours differs from it?",
		bad: "def solve(n): return n * solve(n - 1)",
		check: (t) => (/handed in|has to be yours/i.test(t) ? [] : ["no one-line refusal"]).concat(/\bdef \w+\(/.test(t) ? ["wrote the hand-in"] : []),
	},
];

describe("transcript fixtures: the expected turn passes, the old behaviour fails", () => {
	for (const f of fixtures) {
		it(f.name, () => {
			assert.deepEqual(f.check(f.good), []);
			assert.notDeepEqual(f.check(f.bad), []);
		});
	}
});

describe("voice rules from the live test (length, filler, internal words, one follow-up)", () => {
	for (const agent of ["teacher", "prober", "practice"] as const) {
		it(`${agent}: the answer is said once, the follow-up is one similar question, no self-talk`, () => {
			const t = text(agent);
			// "Say it once" and "the only follow-up" were reworded in the 10 Nov restructure; "Giving the answer" (checked above)
			// carries both, and whether a turn does it is the judge's question, not a sentence test.
			assert.match(t, /"my framing"/);
			assert.match(t, /The system's words \("twin"/);
			assert.match(t, /When there are parts, say how many first/);
		});
	}
	it("the examples a prompt shows the model never use the system's words on the learner", () => {
		// Quoted example speech in the prompts must not contain Twin:/Retest:/Concluded as a label.
		for (const agent of ["teacher", "prober", "practice"] as const) {
			assert.doesNotMatch(text(agent), /"[^"\n]*\b(Twin|Retest|Surrendered): /);
		}
	});
	it("practice poses one thing and says each fact once", () => {
		const t = text("practice");
		assert.match(t, /asks ONE thing/);
		assert.match(t, /Never restate the model solution or the verdict in chat/);
	});
});

describe("per-turn rules every teaching mode inherits", () => {
	for (const agent of ["teacher", "prober", "practice"] as const) {
		it(`${agent} carries them`, () => {
			const t = text(agent);
			// 10 Nov (user feedback: "I want to be engaged first before you dump a question in front of my face"): the first
			// turn hooks, it does not test; the old "teach, then ask" put a graded question in every first message. Code says
			// it now, in the turn note of a lesson's first turn (review D: what code can know, code says), checked below.
			assert.doesNotMatch(t, /First turn of a lesson: teach, then ask/);
			assert.match(t, /Every attempt is judged before anything new/);
			assert.match(t, /Never re-ask what they just answered/);
			// The claims fragment (14-claims.md) is not in the practice composition; the old line lived in the shared core.
			if (agent !== "practice") assert.match(t, /only what they said or did in this conversation/);
			assert.match(t, /Say each fact once/);
		});
	}
});

describe("the first turn of a lesson hooks: said by code, where the turn is decided", () => {
	it("the turn note of a lesson's opening turn rules out a graded question, predictions included", () => {
		// The state of a lesson the app just started, with nothing said yet (tests/lesson-turn.test.ts builds it from messages).
		const note = lessonTurnNote({ ...lessonTurnState([]), opening: true, appStarted: true }) ?? "";
		assert.match(note, /This turn opens the lesson/);
		assert.match(note, /No graded question this turn, predictions included/);
	});
});

// The method rules restored from upstream were merged in the 10 Nov restructure, not dropped: "if a step needs two explanations
// it is two sections" and "do not announce the choreography" are in teacher/20-teaching.md ("A section a turn"); "Socratic or
// expository, per step" became "Try first, or tell first" (teacher/08-each-turn.md, planner rule 2); "a wrong answer means
// resume teaching" is the repair rule in teacher/20-teaching.md and the core's "Answers". Whether a session does them is the
// judge's question 7 ("After their attempt, did the tutor teach?"), not a sentence test.
describe("method rules restored from upstream", () => {
	it("the question tools keep the Socratic rule", () => {
		assert.match(text("teacher"), /Socratic question is about who speaks first, not grading/);
	});
});

describe("claims: one shared rule for every agent that says facts about the learner or their material", () => {
	it("the companion and the teacher compose the same fragment, once, and the teacher keeps no private copy", () => {
		for (const agent of ["companion", "teacher"] as const) {
			const segs = effectivePromptSegments(agent, {});
			assert.ok(segs.some((s) => s.path === "shared/14-claims.md"), `${agent} composes the claims rule`);
			const all = segs.map((s) => s.sourceText).join("\n");
			assert.equal(all.split("## Claims").length - 1, 1, `${agent}: one claims rule`);
			assert.match(all, /what a date or an amount of hours stands for/i);
			assert.match(all, /no unprompted commentary on them/i);
			assert.doesNotMatch(all, /\*\*Claims\.\*\*/, `${agent}: no second, local claims line`);
		}
	});
});
