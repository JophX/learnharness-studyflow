/** A plan turn that is cut off by the output limit is never asked again as it was; a turn that streams for too long is ended; a long turn shows life. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, type AssistantMessage, type FauxResponseStep } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { runSubmitAgent } from "../src/agent/subagents/submit-agent.ts";
import { TURN_TOO_LONG_MESSAGE } from "../src/agent/subagents/pi-run.ts";
import { outlineWritingText, plainFailure } from "../src/server/course-setup/watch.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cut = (): FauxResponseStep => (() => fauxAssistantMessage("thinking out loud...", { stopReason: "length" })) as unknown as FauxResponseStep;

function run(steps: FauxResponseStep[], extra: Record<string, unknown> = {}) {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	const seen: string[] = [];
	const streamFn = ((m: never, ctx: { messages: { role: string; content: unknown }[] }, o: never) => { seen.push(JSON.stringify(ctx.messages.at(-1)?.content)); return faux.streamSimple(m, ctx as never, o); }) as never;
	return {
		seen,
		go: () => runSubmitAgent<{ v: unknown }>({
			role: "teacher", toolName: "submit_x", toolDescription: "x", parameters: Type.Object({ v: Type.Unknown() }), fill: (i) => ({ v: i.v }),
			systemPrompt: "s", prompt: "p", engine: { model: faux.getModel(), level: "off", streamFn } as never, signal: undefined,
			onStep: () => {}, neverSubmitted: "The model did not submit.", maxTurns: 8, nudge: () => "You have not submitted yet. Call submit_x.", ...extra,
		}),
	};
}

describe("a turn cut off by the output limit", () => {
	it("is not asked again as it was, even with a nudge set", async () => {
		const r = run([cut(), cut(), cut()]);
		await assert.rejects(r.go(), /cut off/);
		assert.equal(r.seen.length, 1);
	});
	it("gets one smaller ask, then the run ends with a plain message", async () => {
		const r = run([cut(), cut(), cut()], { lengthNote: "Be compact and submit now." });
		await assert.rejects(r.go(), (e: Error) => /cut off/.test(e.message) && !/Resume/.test(e.message));
		assert.equal(r.seen.length, 2);
		assert.match(r.seen[1]!, /Be compact and submit now/);
	});
	it("shows the learner plain words, with no process or token talk", () => {
		const out = plainFailure("The answer grew too long and was cut off. (after 1 turns; 64000 output tokens; thinking 9 chars)");
		assert.match(out, /Resume/);
		assert.doesNotMatch(out, /token|process|CLI/i);
	});
});

describe("a turn that streams without finishing", () => {
	const slow = (ms: number): FauxResponseStep => ((_c: unknown, o: { signal?: AbortSignal } | undefined) => new Promise<AssistantMessage>((resolve) => {
		const t = setTimeout(() => resolve(fauxAssistantMessage("late")), ms);
		o?.signal?.addEventListener("abort", () => { clearTimeout(t); resolve(fauxAssistantMessage("late")); }, { once: true });
	})) as unknown as FauxResponseStep;
	it("is ended at the wall cap with a plain message, though it never goes silent", async () => {
		const r = run([slow(5000)], { turnMaxMs: 150, turnTickMs: 40 });
		const t0 = Date.now();
		await assert.rejects(r.go(), (e: Error) => e.message === TURN_TOO_LONG_MESSAGE);
		assert.ok(Date.now() - t0 < 2000);
		assert.match(plainFailure(TURN_TOO_LONG_MESSAGE), /Resume/);
	});
	it("reports life while it runs, and the note changes", async () => {
		const ticks: number[] = [];
		const r = run([slow(300)], { turnTickMs: 50, onTurnTick: (ms: number) => ticks.push(ms) });
		await r.go().catch(() => {});
		assert.ok(ticks.length >= 3, `ticks: ${ticks.length}`);
		assert.notEqual(outlineWritingText(ticks[0]!), outlineWritingText(ticks.at(-1)! + 60_000));
		assert.match(outlineWritingText(130_000), /still writing \(2 min/);
	});
});

describe("a CLI exit", () => {
	it("reaches the learner as plain words", () => {
		const out = plainFailure("claude CLI exited with code 1");
		assert.match(out, /Resume/);
		assert.doesNotMatch(out, /CLI|code 1/);
	});
});

describe("plainFailure kinds", () => {
	it("maps usage limit, auth, network and unknown to plain text, and is idempotent", async () => {
		const { failureKind } = await import("../src/server/course-setup/watch.ts");
		const cases: [string, string, RegExp][] = [
			["You've hit your 5-hour limit", "usage", /usage limit.*Resume/],
			["Error 429 rate_limit_error", "usage", /usage limit/],
			["OAuth token expired (401)", "auth", /sign-in has expired/],
			["fetch failed: getaddrinfo ENOTFOUND api.anthropic.com", "network", /connection/],
			["TypeError: x is undefined", "unknown", /stopped unexpectedly/],
		];
		for (const [raw, kind, re] of cases) {
			assert.equal(failureKind(raw), kind);
			const out = plainFailure(raw, "plan");
			assert.match(out, re);
			assert.doesNotMatch(out, /undefined|429|ENOTFOUND|5-hour/);
			assert.equal(plainFailure(out, "plan"), out);
		}
		assert.match(plainFailure("You've hit your 5-hour limit", "plan"), /draft so far is kept/);
		assert.match(plainFailure("You've hit your 5-hour limit", "roles"), /steps already finished/);
	});
});
