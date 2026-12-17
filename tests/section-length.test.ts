/**
 * M04: the section guard. withSectionLength wraps send_to_user in lesson sessions: a teaching section is 250-1,100 words,
 * a short one is reminded once (and delivered), a long one is told to split next time (and delivered), feedback and
 * repairs after an answer are exempt, and nothing is ever withheld.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { askStreak, createSectionGuard, SEND_TO_USER_ACK, sendToUserTool, withSectionLength } from "../src/agent/tools/send-to-user.ts";
import { SEND_TO_USER_TOOL } from "../src/core/native-messages.ts";

const words = (n: number) => Array.from({ length: n }, (_, i) => (i === 0 ? "wrong" : `w${i}`)).join(" ");
const send = async (tool: typeof sendToUserTool, n: number) => {
	const result = await tool.execute("call", { message: words(n) } as never, undefined as never, undefined as never);
	return (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");
};
const answered = [
	{ role: "assistant", content: [{ type: "toolCall", id: "a", name: SEND_TO_USER_TOOL, arguments: { message: words(600) } }, { type: "toolCall", id: "q", name: "quiz", arguments: {} }] },
	{ role: "toolResult", toolCallId: "q", toolName: "quiz", content: [{ type: "text", text: "answer" }], isError: false },
];

const quiz = { name: "quiz", execute: async () => ({ content: [{ type: "text", text: "Question posed" }], details: null }) } as never;
const ask = async (tool: { execute: (...a: never[]) => Promise<{ content: { text: string }[]; isError?: boolean }> }) => {
	const r = await tool.execute("q" as never, {} as never);
	return { text: r.content[0]!.text, error: Boolean(r.isError) };
};

describe("section guard", () => {
	it("a short section is delivered, and the question that ends it is bounced once", async () => {
		const g = createSectionGuard([]);
		const send1 = g.wrapSend(sendToUserTool);
		assert.equal(await send(send1, 10), SEND_TO_USER_ACK, "no nag at send");
		const q = g.wrapQuestion(quiz as never) as never;
		const first = await ask(q);
		assert.equal(first.error, true);
		assert.match(first.text, /at least one real step/);
		assert.deepEqual(await ask(q), { text: "Question posed", error: false }, "goes through when asked again");
	});

	it("a section sent in two parts is not nagged", async () => {
		const g = createSectionGuard([]);
		const send1 = g.wrapSend(sendToUserTool);
		assert.equal(await send(send1, 20), SEND_TO_USER_ACK);
		assert.equal(await send(send1, 20), SEND_TO_USER_ACK);
		assert.deepEqual(await ask(g.wrapQuestion(quiz as never) as never), { text: "Question posed", error: false });
	});

	it("a warm-up question with no section text, and feedback after an answer, are not bounced", async () => {
		assert.equal((await ask(createSectionGuard([]).wrapQuestion(quiz as never) as never)).error, false);
		const g = createSectionGuard(answered as never);
		await send(g.wrapSend(sendToUserTool), 10);
		assert.equal((await ask(g.wrapQuestion(quiz as never) as never)).error, false);
	});

	it("80-150 words passes silently, and so do the edges 30 and 250", async () => {
		for (const n of [30, 100, 150, 250]) {
			const g = createSectionGuard([]);
			assert.equal(await send(g.wrapSend(sendToUserTool), n), SEND_TO_USER_ACK, `${n} words`);
			assert.equal((await ask(g.wrapQuestion(quiz as never) as never)).error, false);
		}
	});

	it("over 320 words: delivered and told to split next time", async () => {
		const text = await send(withSectionLength(sendToUserTool, []), 500);
		assert.match(text, /Shown to them/);
		assert.match(text, /cut it/i);
	});

	it("a long section after an answer is still held to the upper limit", async () => {
		assert.match(await send(withSectionLength(sendToUserTool, answered as never), 500), /cut it/i);
	});

	it("earlier sections do not count toward this turn", async () => {
		const history = [{ role: "assistant", content: [{ type: "toolCall", id: "a", name: SEND_TO_USER_TOOL, arguments: { message: words(2000) } }] }];
		const g = createSectionGuard(history as never);
		await send(g.wrapSend(sendToUserTool), 10);
		assert.equal((await ask(g.wrapQuestion(quiz as never) as never)).error, true);
	});
});

describe("answer turns are held to 170 words", () => {
	it("a reply over 150 words is held back once, then delivered with a note to cut; 200 in a first message is not", async () => {
		const tool = withSectionLength(sendToUserTool, answered as never);
		const first = await tool.execute("c", { message: words(200) } as never, undefined as never, undefined as never);
		assert.match(JSON.stringify(first.content), /Not shown yet/);
		assert.match(await send(tool, 200), /cut it/i);
		assert.equal(await send(withSectionLength(sendToUserTool, answered as never), 120), SEND_TO_USER_ACK);
		assert.doesNotMatch(await send(withSectionLength(sendToUserTool, []), 200), /cut it/i);
	});
});

describe("one question, shown once", () => {
	it("a lesson message may end on a plain question; the card is then the thing dropped, never the prose", async () => {
		const g = createSectionGuard([], { teacher: true });
		const first = await g.wrapSend(sendToUserTool).execute("c", { message: `${words(60)} Which set?` } as never, undefined as never, undefined as never);
		assert.match(JSON.stringify(first.content), /Shown to them/);
		const card = await (g.wrapQuestion({ name: "quiz", execute: async () => ({ content: [{ type: "text", text: "posed" }], details: null }) } as never) as unknown as { execute: (...a: unknown[]) => Promise<{ content: { text: string }[]; isError?: boolean; details?: { dropped?: boolean } }> }).execute("c", { question: "Which set?" });
		assert.equal(card.details?.dropped, true);
		assert.match(card.content[0]!.text, /already ends on a question/);
	});
	it("the ask in the second-to-last sentence still counts: the card repeating it is dropped (12 Nov)", async () => {
		const g = createSectionGuard([], { teacher: true });
		await g.wrapSend(sendToUserTool).execute("c", { message: `${words(60)} Which program would produce /odom, and which would produce /map? Rough guesses are fine.` } as never, undefined as never, undefined as never);
		const card = await (g.wrapQuestion({ name: "quiz", execute: async () => ({ content: [{ type: "text", text: "posed" }], details: null }) } as never) as unknown as { execute: (...a: unknown[]) => Promise<{ details?: { dropped?: boolean } }> }).execute("c", { question: "Which program would produce /odom?" });
		assert.equal(card.details?.dropped, true);
	});
	it("a card after prose that did not end on a question is posed as before", async () => {
		const g = createSectionGuard([], { teacher: true });
		await g.wrapSend(sendToUserTool).execute("c", { message: `${words(60)} Look at the loop.` } as never, undefined as never, undefined as never);
		const r = await ask(g.wrapQuestion(quiz as never) as never);
		assert.equal(r.error, false);
	});
});

/** A second ask in a row: the learner already asked once earlier in the conversation. */
const again = (h: unknown[]) => [{ role: "user", content: [{ type: "text", text: "just tell me the answer" }] }, { role: "assistant", content: [{ type: "text", text: "Here is a hint." }] }, ...h];

describe("teaching-turn guards: card duplicates, invented history, re-asks, missing verdicts", () => {
	const card = "Spatial locality means that after reading address a, the next reads are likely close to a, so one 64 byte cache line serves sixteen consecutive int reads with one miss";
	const hist = (question: string, extra: Record<string, unknown> = {}, learner = "I think 2048 misses") => [
		{ role: "assistant", content: [{ type: "toolCall", id: "q1", name: "explain", arguments: { question, correctAnswer: card, ...extra } }] },
		{ role: "toolResult", toolCallId: "q1", toolName: "explain", content: [{ type: "text", text: learner }], isError: false },
	];
	const raw = async (tool: { execute: (...a: never[]) => Promise<{ content: readonly { type: string; text?: string }[] }> }, args: object) =>
		JSON.stringify((await tool.execute("c" as never, args as never)).content);

	it("prose that restates the card is held back once, a short verdict goes through", async () => {
		const history = again(hist("How many misses does the loop take over 1024 ints?", {}, "just tell me the answer"));
		const t = withSectionLength(sendToUserTool, history as never);
		assert.match(await raw(t, { message: `${card}. So the answer is that a 64 byte line serves sixteen int reads.` }), /already shows the answer/);
		assert.match(await raw(t, { message: `${card}. So the answer is that a 64 byte line serves sixteen int reads.` }), /already shows the answer/, "held twice at most");
		assert.match(await raw(t, { message: `${card}. So the answer is that a 64 byte line serves sixteen int reads.` }), /Shown to them/);
		const t2 = withSectionLength(sendToUserTool, history as never);
		assert.match(await raw(t2, { message: "2048 is the number of reads, not misses. Count lines, not reads: your count ignores that each miss brings in 16 ints." }), /Shown to them/);
	});

	it("claims about what the learner said earlier must be in the conversation", async () => {
		const t = withSectionLength(sendToUserTool, hist("How many misses?") as never);
		assert.match(await raw(t, { message: "Not quite. That is how you got 64 for Loop A earlier. Look at the stride instead." }), /nothing like it is in the conversation/);
		const ok = withSectionLength(sendToUserTool, hist("How many misses?", {}, "64 for loop A") as never);
		assert.match(await raw(ok, { message: "Not quite. That is how you got 64 for Loop A earlier. Look at the stride instead." }), /Shown to them/);
	});

	it("a question that re-asks the one just answered, or holds two questions, is bounced once", async () => {
		const q = "How many cache misses does the loop take over 1024 ints?";
		const g = createSectionGuard(hist(q) as never);
		await send(g.wrapSend(sendToUserTool), 40);
		const wq = g.wrapQuestion(quiz as never) as never;
		assert.equal((await ask(wq as never)).error, false, "no question text, nothing to compare");
		const g2 = createSectionGuard(hist(q) as never);
		await send(g2.wrapSend(sendToUserTool), 40);
		const wq2 = g2.wrapQuestion({ name: "explain", execute: async () => ({ content: [{ type: "text", text: "posed" }], details: null }) } as never) as never;
		const call = async (question: string) => ((await (wq2 as { execute: (...a: unknown[]) => Promise<{ content: { text: string }[] }> }).execute("c", { question })).content[0]!.text);
		assert.match(await call("How many misses does the loop take over 1024 ints in total?"), /question they just answered/);
		assert.match(await call("Why is one line enough? And what about 2048?"), /more than one question/);
		assert.equal(await call("Which address starts the second line?"), "posed");
	});

	it("a turn bounces at most twice: the third check goes through", async () => {
		const t = withSectionLength(sendToUserTool, again(hist("How many misses?", {}, "just tell me the answer")) as never);
		assert.match(await raw(t, { message: `${card}. So the answer is that a 64 byte line serves sixteen int reads.` }), /already shows the answer/, "bounce 1: restates the card");
		assert.match(await raw(t, { message: `${card}. So the answer is that a 64 byte line serves sixteen int reads.` }), /already shows the answer/, "bounce 2: restates the card");
		assert.match(await raw(t, { message: "That is how you got 64 for Loop A earlier. Look at the stride instead." }), /Shown to them/, "third check: over the cap, delivered");
	});

	it("an attempt is not made to wait for a verdict: the next question goes through", async () => {
		const g = createSectionGuard(hist("How many misses?") as never);
		assert.equal((await ask(g.wrapQuestion(quiz as never) as never)).error, false);
	});
});

describe("verdict that mostly repeats a long card; invented speech", () => {
	const card = "Temporal locality: the same addresses are reused soon after they were last used. The first pass misses and loads a[0..15] into the cache; later passes find the data still there (hits), so they are served at cache speed instead of from main memory. ";
	it("catches the real turn-2 verdict, not a normal one", async () => {
		const { restatesCard } = await import("../src/agent/tools/send-to-user.ts");
		assert.equal(restatesCard("Temporal locality: correct. Missing half: pass 1 misses and loads `a[0..15]`, and later passes hit because the data stays in the cache.", card), true);
		assert.equal(restatesCard("Right kind of locality. You never said why pass two is faster; think about where a[0] lives by then.", card), false);
	});
	it("holds a 'you said' sentence whose words the learner never wrote", async () => {
		const { inventedHistory } = await import("../src/agent/tools/send-to-user.ts");
		assert.ok(inventedHistory("You said you hold memory hierarchies and eviction policies.", "take me along the path"));
		assert.equal(inventedHistory("You said you hold memory hierarchies.", "I already hold memory hierarchies"), null);
	});
});

describe("answer once (live test, 7 Nov 2026)", () => {
	const recallCard = "4000 B / 64 B ≈ 63 lines, so about 63 misses. Each line holds 16 consecutive floats and the loop reads all of them, so nearly 100% of each fetched line is used (versus 4/64 ≈ 6% in the struct array). About 16× fewer misses.";
	const hist = (learner: string) => [
		{ role: "assistant", content: [{ type: "toolCall", id: "q1", name: "recall", arguments: { question: "Using lines of 64 B: roughly how many misses does the loop over `float x[1000]` cause, and what fraction of each fetched line is used?", correctAnswer: recallCard } }] },
		{ role: "toolResult", toolCallId: "q1", toolName: "recall", content: [{ type: "text", text: learner }], isError: false },
	];
	const raw = async (tool: { execute: (...a: never[]) => Promise<{ content: readonly { type: string; text?: string }[] }> }, message: string) =>
		JSON.stringify((await tool.execute("c" as never, { message } as never)).content);
	const restated = "Fair, two honest tries. The answer:\n\n**About 63 misses, and nearly 100% of each line used.**\n\n1. `float x[1000]` is 1000 × 4 B = 4000 B.\n2. A line is 64 B, so 4000 / 64 = 62.5, which rounds up to 63 lines.\n3. The loop touches each line once for a miss. A line holds 16 floats (64 / 4), and the loop reads all 16, so the other 15 reads hit.\n\nIn the struct array, consecutive `x` values are 64 B apart. Each `x` sits in its own line, so you get 1000 misses and use 4 of 64 B.";
	it("after just-tell-me the card has the answer: prose that says it again is held, the short verdict goes through", async () => {
		const t = withSectionLength(sendToUserTool, again(hist("just tell me the answer")) as never);
		assert.match(await raw(t, restated), /already shows the answer/);
		assert.match(await raw(t, "Fair, two honest tries. The card above has the answer. Your slip both times was counting elements instead of distinct lines touched."), /Shown to them/);
	});
	it("the hold survives other bounces in the turn (own cap)", async () => {
		const t = withSectionLength(sendToUserTool, again(hist("just tell me the answer")) as never);
		assert.match(await raw(t, "That is how you got 64 earlier."), /nothing like it/);
		assert.match(await raw(t, restated), /already shows the answer/);
		assert.match(await raw(t, restated), /already shows the answer/);
	});
	it("on a first wrong attempt the solution is held back too: verdict and a hint", async () => {
		const t = withSectionLength(sendToUserTool, hist("still 1000 misses, the layout does not change the number of misses") as never);
		assert.match(await raw(t, restated), /has not asked for it/);
		assert.match(await raw(t, "Wrong: you counted array elements. A miss brings in a whole block, so first work out how much one block holds."), /Shown to them/);
	});
});

describe("lessons: the first ask for the answer gets a hint, the second the worked answer (live test, 7 Nov 2026)", () => {
	const card = "Stride = 6 floats × 4 bytes = 24 bytes (start of one vertex to the start of the next). Offset = 3 floats × 4 bytes = 12 bytes (color begins after the three position floats). Color has 3 components.";
	const q = (text: string) => [
		{ role: "assistant", content: [{ type: "toolCall", id: "q1", name: "explain", arguments: { question: "Using the layout above (4-byte floats): how many floats from one vertex's start to the next vertex's start, and how many floats into a vertex does the color begin? Give both in bytes.", correctAnswer: card } }] },
		{ role: "toolResult", toolCallId: "q1", toolName: "explain", content: [{ type: "text", text: JSON.stringify({ kind: "explain", text }) }], isError: false },
	];
	const attempt = [{ role: "toolResult", toolName: "explain", content: [{ type: "text", text: JSON.stringify({ kind: "explain", text: "stride 12 bytes and offset 0" }) }] }];
	const raw = async (tool: { execute: (...a: never[]) => Promise<{ content: readonly { type: string; text?: string }[] }> }, message: string) =>
		JSON.stringify((await tool.execute("c" as never, { message } as never)).content);
	const full = "Fair, you've tried this twice. Here is the full answer. Memory, as float indices (each float is 4 bytes): - **Stride** = start of one vertex to the start of the next = 6 floats × 4 bytes = **24 bytes**. It is the same for every attribute, because it measures vertex to vertex. - **Offset (color)** = where color begins inside a vertex = 3 floats × 4 bytes = **12 bytes**, after the three position floats.";
	const hint = "Fair. A hint instead: stride is measured from one whole vertex to the next, so count every float in a vertex, not just the color ones.";
	it("askStreak counts consecutive asks only", () => {
		assert.equal(askStreak([...attempt, ...q("just tell me the answer")] as never), 1);
		assert.equal(askStreak(again(q("just tell me the answer")) as never), 2);
		assert.equal(askStreak([...q("just tell me the answer"), ...attempt, ...q("just tell me the answer")] as never), 1);
	});
	it("first ask: the full answer in prose is held, a hint goes through", async () => {
		const t = withSectionLength(sendToUserTool, [...attempt, ...q("just tell me the answer")] as never);
		assert.match(await raw(t, full), /FIRST ask/);
		assert.match(await raw(t, hint), /Shown to them/);
	});
	it("second ask: the worked answer is the card's, short prose goes through", async () => {
		const t = withSectionLength(sendToUserTool, again(q("just tell me the answer")) as never);
		assert.match(await raw(t, full), /already shows the answer/);
	});
});

describe("verdict hold: no fixed token, only no grading of a missing answer and no second verdict", () => {
	const mkHist = (reply: object | string) => [
		{ role: "assistant", content: [{ type: "toolCall", id: "q1", name: "explain", arguments: { question: "What is the run time of one pass?", correctAnswer: "2.8 hours." } }] },
		{ role: "toolResult", toolCallId: "q1", toolName: "explain", content: [{ type: "text", text: typeof reply === "string" ? reply : JSON.stringify(reply) }], isError: false },
	];
	const hist = mkHist({ kind: "explain", text: "2.8 hours, and the speedup is 5." });
	const run = (g: ReturnType<typeof createSectionGuard>, message: string) => (g.wrapSend(sendToUserTool) as unknown as { execute: (...a: unknown[]) => Promise<{ content: { text: string }[] }> }).execute("c", { message }).then((r) => r.content.map((c) => c.text).join(" "));
	const askQ = (g: ReturnType<typeof createSectionGuard>) => (g.wrapQuestion({ name: "explain", execute: async () => ({ content: [{ type: "text", text: "posed" }], details: null }) } as never) as unknown as { execute: (...a: unknown[]) => Promise<{ content: { text: string }[] }> }).execute("c", { question: "What does a context hold?" }).then((r) => r.content[0]!.text);
	it("a message that goes straight on, with no verdict word at all, is delivered, and the next question is posed", async () => {
		const g = createSectionGuard(hist as never, { teacher: true });
		assert.match(await run(g, "Next, where those bytes go. The buffer lives on the GPU, and the VAO says how to read it."), /Shown to them/);
		assert.equal(await askQ(g), "posed");
	});
	it("any phrasing of a verdict goes through when there is an answer", async () => {
		assert.match(await run(createSectionGuard(hist as never, { teacher: true }), "Hm, that run time holds up, the speedup does not."), /Shown to them/);
	});
	it("grading an answer that was never given (they passed) is held once", async () => {
		const g = createSectionGuard(mkHist("I don't know") as never, { teacher: true });
		assert.match(await run(g, "Not quite, the run time is 2.8 hours."), /have not given an answer to grade/);
		assert.match(await run(g, "Not quite, the run time is 2.8 hours."), /Shown to them/, "once only");
	});
	it("a second verdict in one turn is held once", async () => {
		const live: unknown[] = [...hist];
		const g = createSectionGuard(hist as never, { teacher: true, live: () => live });
		live.push({ role: "assistant", content: [{ type: "text", text: "Your run time of 2.8 hours is right. The speedup of 5 is not right." }] });
		assert.match(await run(g, "Not quite on the speedup."), /already got its verdict/);
	});
	it("a plain-text verdict then a question is posed", async () => {
		const live: unknown[] = [...hist];
		const g = createSectionGuard(hist as never, { teacher: true, live: () => live });
		live.push({ role: "assistant", content: [{ type: "text", text: "Your worked run time of 2.8 hours is right. The speedup of 5 is not right." }] });
		assert.equal(await askQ(g), "posed");
	});
});

describe("a refused question call after shown text", () => {
	const twoQs = (tool: never) => (tool as { execute: (...a: never[]) => Promise<{ content: { text: string }[] }> }).execute("q" as never, { question: "What is a? And b?" } as never).then((r) => r.content[0]!.text);
	it("says the text above was already shown, so the model does not send it again", async () => {
		const g = createSectionGuard([]);
		await send(g.wrapSend(sendToUserTool), 100);
		assert.match(await twoQs(g.wrapQuestion(quiz as never) as never), /already shown to the learner; do not repeat it, only ask exactly one thing/);
	});
	it("says nothing about shown text when nothing was sent", async () => {
		const g = createSectionGuard([]);
		const text = await twoQs(g.wrapQuestion(quiz as never) as never);
		assert.doesNotMatch(text, /already shown/);
		assert.match(text, /Ask exactly one thing/);
	});
	it("the short-section bounce carries the same note", async () => {
		const g = createSectionGuard([]);
		await send(g.wrapSend(sendToUserTool), 10);
		assert.match((await ask(g.wrapQuestion(quiz as never) as never)).text, /already shown to the learner; do not repeat it, only the missing step/);
	});
});

describe("section guard: logistics questions are not graded", () => {
	const missedChat = (tool: string, q: string) => [
		{ role: "user", content: [{ type: "text", text: "i missed everything this week" }] },
		{ role: "assistant", content: [{ type: "toolCall", id: "q1", name: tool, arguments: { question: q, options: [{ label: "CG" }, { label: "AI" }] } }] },
		{ role: "toolResult", toolCallId: "q1", toolName: tool, content: [{ type: "text", text: "CG" }], isError: false },
	];
	it("an answered ask_user_question gets a follow-up question with no verdict and no re-ask hold", async () => {
		const g = createSectionGuard(missedChat("ask_user_question", "Which course did you miss this week?") as never);
		const r = await ask(g.wrapQuestion(quiz as never) as never);
		assert.deepEqual(r, { text: "Question posed", error: false });
		const again = createSectionGuard(missedChat("ask_user_question", "Which course did you miss this week?") as never);
		const q = again.wrapQuestion({ name: "q", execute: async () => ({ content: [{ type: "text", text: "ok" }], details: null }) } as never) as never;
		const res = await (q as { execute: (...a: unknown[]) => Promise<{ isError?: boolean; content: { text: string }[] }> }).execute("x", { question: "Which course did you miss this week, then?" });
		// no verdict hold for logistics (above), but the session-wide "never the same question twice" rule (d629d90) still applies to it.
		assert.equal(Boolean(res.isError), true);
		assert.match(res.content[0]!.text, /already asked this earlier/);
	});
	it("a graded quiz answer is not made to wait for a verdict", async () => {
		const g = createSectionGuard(missedChat("quiz", "Which one is right here?") as never);
		const r = await ask(g.wrapQuestion(quiz as never) as never);
		assert.equal(r.error, false);
	});
});
