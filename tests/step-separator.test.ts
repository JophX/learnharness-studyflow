import test from "node:test";
import assert from "node:assert/strict";
import { partRenders, stepSeparatorVisible, reasoningRowVisible, type PartRenderCtx } from "../components/step-separator";

const T = (text: string) => ({ type: "text", text });
const S = { type: "step-start" };
const R = { type: "reasoning", text: "" };
const RT = (text: string) => ({ type: "reasoning", text });

type P = { type: string; text?: string; state?: string; errorText?: string };
const ctx = (over: Partial<PartRenderCtx<P>> = {}): PartRenderCtx<P> => ({
	showDetails: false,
	hasArtifactRenderer: name => ["demo", "research", "pdf", "read"].includes(name),
	isMalformedQuestion: () => false,
	...over,
});
const C = ctx();

test("no rule before any content or at a streaming tail", () => {
	assert.equal(stepSeparatorVisible([S, R, T("hi")], 0, C), false);
	assert.equal(stepSeparatorVisible([T("a"), S], 1, C), false);
	assert.equal(stepSeparatorVisible([T("a"), S, R], 1, C), false);
});
test("consecutive step-starts draw no rule", () => {
	assert.equal(stepSeparatorVisible([T("a"), S, S, T("b")], 1, C), false);
	assert.equal(stepSeparatorVisible([T("a"), S, S, T("b")], 2, C), true);
});
test("rule between two content steps", () => {
	assert.equal(stepSeparatorVisible([T("a"), S, T("b")], 1, C), true);
	assert.equal(stepSeparatorVisible([T("a"), S, { type: "tool-quiz", state: "output-available" }], 1, C), true);
});

test("tool calls that render nothing draw no rule", () => {
	const turn = [
		T("a"),
		S,
		{ type: "tool-mind_note", state: "output-available" },
		S,
		{ type: "tool-probe_next", state: "output-available" },
		S,
		T("b"),
	];
	const rules = turn.map((_, i) => i).filter(i => turn[i]!.type === "step-start" && stepSeparatorVisible(turn, i, C));
	assert.deepEqual(rules, [5]);
});

test("an answered question counts as content, a pending one does not", () => {
	assert.equal(stepSeparatorVisible([T("a"), S, { type: "tool-ask_user_question", state: "output-available" }], 1, C), true);
	assert.equal(stepSeparatorVisible([T("a"), S, { type: "tool-ask_user_question", state: "input-available" }], 1, C), false);
	assert.equal(stepSeparatorVisible([T("a"), S, { type: "tool-ask_user_question", state: "input-streaming" }], 1, C), false);
});

test("a malformed question counts as content", () => {
	const malformed = ctx({ isMalformedQuestion: p => p.type === "tool-quiz" });
	assert.equal(stepSeparatorVisible([T("a"), S, { type: "tool-quiz", state: "input-available" }], 1, malformed), true);
});

test("streaming tool calls and registry tools count; plain unknown tools do not", () => {
	assert.equal(partRenders({ type: "tool-mind_note", state: "input-streaming" }, C), true);
	assert.equal(partRenders({ type: "tool-demo", state: "input-available" }, C), true);
	assert.equal(partRenders({ type: "tool-mind_note", state: "input-available" }, C), false);
});

test("output errors (a held-back reply, bad args) never render: the learner sees no retry", () => {
	assert.equal(partRenders({ type: "tool-mind_note", state: "output-error", errorText: "bad args" }, C), false);
	assert.equal(partRenders({ type: "tool-send_to_user", state: "output-error", errorText: "Not shown yet" }, ctx({ showDetails: true })), false);
	assert.equal(partRenders({ type: "tool-mind_note", state: "output-error", errorText: "Operation aborted" }, C), false);
});

test("internal work rows and reasoning show only with Details on", () => {
	assert.equal(partRenders({ type: "tool-read", state: "output-available" }, C), false);
	assert.equal(partRenders(RT("real thought"), C), false);
	const details = ctx({ showDetails: true });
	assert.equal(partRenders({ type: "tool-read", state: "output-available" }, details), true);
	assert.equal(partRenders(RT("real thought"), details), true);
	assert.equal(partRenders(RT("  "), details), false);
});

test("data-plan-block draws nothing (the map is in the side panel); text keeps its rule", () => {
	assert.equal(partRenders({ type: "data-plan-block" }, C), false);
	assert.equal(partRenders(T("   "), C), false);
});

test("empty thinking rows never settle on screen", () => {
	assert.equal(reasoningRowVisible("", false), false);
	assert.equal(reasoningRowVisible("  \n", false), false);
	assert.equal(reasoningRowVisible(undefined, false), false);
	assert.equal(reasoningRowVisible("", true), true);
	assert.equal(reasoningRowVisible("real thought", false), true);
});
