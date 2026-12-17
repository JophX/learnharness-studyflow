/**
 * The State block (core/session-state.ts) and its parts in core/assistance.ts: room, load, the help rung from load, the
 * caps, and the delivery guard's narrowed history check. Behaviour only; pure inputs.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadOf, loadSignalsOf, room, rungForLoad, helpTurn } from "../src/core/assistance.ts";
import { latelyLine, openStepIn, ownerForRung, sessionState, stateBlock } from "../src/core/session-state.ts";
import { inventedHistory } from "../src/agent/tools/send-to-user.ts";

const now = Date.UTC(2026, 10, 10, 12, 0);
const user = (text: string, at = now) => ({ id: `u${Math.random()}`, role: "user", content: text, timestamp: at });
const asst = (text: string) => ({ id: `a${Math.random()}`, role: "assistant", content: [{ type: "text", text }] });
const card = (extra = "") => `# The lesson plan: teach from it\nNow: s2 "Find the hooks" (12 min). Check target L2. Their level here: L1.\n${extra}Plan left: 3 steps, about 40 min.\nHELP from a nudge (higher when "Help starts at" is higher), up one rung at a time`;
const answer = (correct: boolean | undefined, extra: object = {}) => ({ role: "toolResult", toolName: "quiz", toolCallId: `t${Math.random()}`, content: [], details: { ...(correct === undefined ? {} : { correct }), ...extra } });

describe("room", () => {
	it("days away is open, a day is short, hours is none", () => {
		assert.equal(room({ timeRung: 0 }), "open");
		assert.equal(room({ timeRung: 1 }), "short");
		assert.equal(room({ timeRung: 2 }), "short");
		assert.equal(room({ timeRung: 3 }), "none");
		assert.equal(room({ timeRung: 4 }), "none");
	});
	it("work left that eats the hours left takes a notch", () => {
		assert.equal(room({ timeRung: 0, hoursLeft: 100, minutesLeft: 60 }), "open");
		assert.equal(room({ timeRung: 0, hoursLeft: 2, minutesLeft: 90 }), "short");
		assert.equal(room({ timeRung: 2, hoursLeft: 4, minutesLeft: 180 }), "none");
	});
});

describe("load and the rung it calls for", () => {
	it("a quiet transcript is low load and they drive", () => {
		const s = loadSignalsOf([user("ok, I think the vertex shader runs per vertex"), asst("Right.")]);
		assert.equal(loadOf(s), "low");
		assert.equal(rungForLoad(s), 0);
	});
	it("a typed idk and a miss raise it; saying so counts double", () => {
		assert.equal(loadOf(loadSignalsOf([user("idk"), answer(false)])), "raised");
		const s = loadSignalsOf([user("this is too much, I'm lost")]);
		assert.equal(loadOf(s), "raised");
		assert.equal(loadOf(loadSignalsOf([user("this is too much"), user("I'm lost, too fast")])), "high");
	});
	it("two turns without progress raise help one rung more", () => {
		const one = loadSignalsOf([user("I think shaders are big"), answer(false)]);
		const two = loadSignalsOf([user("I think shaders are big"), answer(false), user("idk")]);
		assert.equal(one.stallRun, 1);
		assert.equal(two.stallRun, 2);
		assert.ok(rungForLoad(two) > rungForLoad(one));
	});
	it("progress ends the run", () => {
		assert.equal(loadSignalsOf([answer(false), answer(false), answer(true)]).stallRun, 0);
	});
	it("many new terms in the tutor's last messages count as load", () => {
		const dense = asst("A **vertex** goes through the **rasteriser**, then the **fragment** stage, with **depth** and `gl_Position`.");
		assert.equal(loadSignalsOf([user("what is a pipeline"), dense]).newTerms, 5);
		const known = [user("vertex rasteriser fragment depth gl_position"), asst("ok"), dense];
		assert.equal(loadSignalsOf(known).newTerms, 0);
	});
});

describe("help is the higher of time and load", () => {
	it("time alone leaves they drive; load lifts it; the time-only base stays for gates", () => {
		const calm = helpTurn({ messages: [user("hello")], nowMs: now });
		assert.equal(calm.rung, 0);
		const loaded = helpTurn({ messages: [user("I'm lost"), answer(false), user("idk")], nowMs: now });
		assert.equal(loaded.base, 0);
		assert.ok(loaded.rung >= 2);
		const due = helpTurn({ messages: [user("it's due in 2 hours")], nowMs: now });
		assert.equal(due.rung, 4);
	});
});

describe("the State block", () => {
	it("has the five lines in the agreed form", () => {
		const text = stateBlock(sessionState({ context: card(), messages: [user("lets start"), asst("Look at this.")], nowMs: now }));
		const lines = text.split("\n");
		assert.equal(lines[0], "State:");
		assert.match(lines[1]!, /^- Step: Find the hooks \((theirs|together|mine)\)$/);
		assert.equal(lines[2], "- Uses: nothing on record");
		assert.equal(lines[3], "- Bring back: nothing");
		assert.match(lines[4]!, /^- Room to explore: (none|short|open)$/);
		assert.match(lines[5]!, /^- Load: (low|raised|high)$/);
		assert.match(lines[6]!, /^- Help starts at: (they drive|nudge|pointer|part|worked step)$/);
		assert.equal(lines[7], "- Ear: reading");
		assert.match(lines[8]!, /^- Seen this session: .+/);
	});
	it("the block knows the learner: what the step stands on, one thing to bring back, whether they listen, and an attempt in hand", () => {
		const text = stateBlock(sessionState({ context: card(), messages: [user("go"), asst("ok")], nowMs: now, inputs: { uses: [{ name: "matrix product", tag: "held" }, { name: "depth buffer", tag: "said, not shown" }], bringBack: "normal vectors (needed for the exam, 20 Nov)", listening: true, attempt: true } }));
		assert.match(text, /^- Uses: matrix product \(held\); depth buffer \(said, not shown\)$/m);
		assert.match(text, /^- Bring back: normal vectors \(needed for the exam, 20 Nov\)$/m);
		assert.match(text, /^- Ear: listening/m);
		assert.match(text, /^- Help starts at: none until they hand in$/m);
	});
	it("reads the step, the plan's own start rung and the owner from the card", () => {
		const o = openStepIn(card("Owner: together\n"));
		assert.deepEqual(o, { id: "s2", title: "Find the hooks", owner: "together", help: 1, minutesLeft: 40 });
		const s = sessionState({ context: card(), messages: [user("go")], nowMs: now });
		assert.equal(s.help, 1, "the step starts at a nudge");
		assert.equal(s.owner, "theirs");
		assert.equal(ownerForRung(3), "together");
		assert.equal(ownerForRung(4), "mine");
	});
	it("without a plan the step is what they are working on", () => {
		assert.match(stateBlock(sessionState({ messages: [user("go")], nowMs: now })), /- Step: what they are working on now \(theirs\)/);
	});
	it("no room or high load: no planned mistakes, two options, one new term", () => {
		const hurried = stateBlock(sessionState({ context: card(), messages: [user("it's due in 2 hours")], nowMs: now }));
		assert.match(hurried, /Room to explore: none/);
		assert.match(hurried, /No planned mistakes this turn: two options at most, one new term at most/);
		const loaded = stateBlock(sessionState({ context: card(), messages: [user("too much, I'm lost"), user("too fast, idk")], nowMs: now }));
		assert.match(loaded, /Load: high/);
		assert.match(loaded, /No planned mistakes/);
		assert.doesNotMatch(stateBlock(sessionState({ context: card(), messages: [user("go")], nowMs: now })), /No planned mistakes/);
	});
	it("one unresolved wrong turn at a time; two stalls raise help", () => {
		const one = stateBlock(sessionState({ context: card(), messages: [user("go"), answer(false)], nowMs: now }));
		assert.match(one, /One wrong turn is still open/);
		const two = stateBlock(sessionState({ context: card(), messages: [user("go"), answer(false), user("idk")], nowMs: now }));
		assert.match(two, /no progress for two turns/);
		assert.doesNotMatch(two, /One wrong turn is still open/);
	});
	it("seen this session lists lab opens, card results and their words, newest last", () => {
		const labCall = { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "lab_open", arguments: { labId: "gl-pipeline" } }] };
		const s = sessionState({ context: card(), messages: [user("show me the pipeline"), labCall, answer(true)], nowMs: now });
		assert.equal(s.seen, 'said "show me the pipeline"; opened lab gl-pipeline; answered a card right');
	});
});

describe("the invented-history guard holds only on what the learner said or got", () => {
	it("holds a number attributed to them that they never wrote", () => {
		assert.equal(inventedHistory("You got 64 on that one.", "I answered 42"), "64");
	});
	it("does not hold the plan's own steps and cards", () => {
		assert.equal(inventedHistory("Before you touch anything, open card 3.", "go on"), null);
		assert.equal(inventedHistory("Earlier in the plan there were 3 steps, last time we only did 2.", "go on"), null);
	});
});

describe("latelyLine", () => {
	const withCard = (text: string) => ({ id: `a${Math.random()}`, role: "assistant", content: [{ type: "text", text }, { type: "toolCall", name: "quiz", arguments: {} }] });
	it("needs two turns", () => assert.equal(latelyLine([asst("Fair point.")]), undefined));
	it("shows openings, card vs prose and repeated first words, under 250 chars, no instruction", () => {
		const msgs = [asst("Fair enough, that is how most people read it. More."), withCard("Fair, so try this one. Go."), asst("Right, the stack grows down here."), withCard("Fair question about the heap. Try."), asst("So the pointer moves first, then the frame is built.")];
		const l = latelyLine(msgs)!;
		assert.ok(l.length <= 250, l);
		assert.match(l, /"Right, the stack grows down here"/);
		assert.match(l, /2 of 5 ended on a card, 3 in prose/);
		assert.match(l, /"Fair" x3/);
		assert.doesNotMatch(l, /(should|avoid|never|don't)/i);
	});
	it("only the last six turns count and long openings still fit", () => {
		const long = "Absolutely wonderful thoughtful remarkable extraordinary observation indeed friend. x";
		const l = latelyLine(Array.from({ length: 9 }, () => asst(long)))!;
		assert.ok(l.length <= 250);
		assert.match(l, /your last 6\)/);
	});
	it("appears in the block", () => {
		const s = sessionState({ context: card(), messages: [asst("Fair."), asst("Fair again.")], nowMs: now });
		assert.match(stateBlock(s), /^- Lately /m);
	});
});
