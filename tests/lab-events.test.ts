/** P5 (G20): lab events on the wire, in the store, in the trace; a gate answer is the only thing that starts a turn. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as fs from "node:fs";
import { parseLabEventBatch, hasGateAnswer } from "../src/core/contracts/lab-events.ts";
import { appendLabEvents, readLabEvents, eventsFile } from "../src/store/lab-events.ts";
import { gradeGate, labTrace } from "../src/core/lab-trace.ts";
import { createLabEventBatcher, gateAnswerText } from "../src/core/lab-event-batcher.ts";
import { labTraceFor } from "../src/server/lab-events.ts";
import type { LabEvent } from "../src/core/lab-kit/kit.ts";
import type { LabSpec } from "../src/core/contracts/runbook.ts";

const ev = (kind: string, t: number, extra: Record<string, unknown> = {}, lab = "gl-pipeline"): LabEvent => ({ type: "lab-event", v: 1, lab, t, kind, ...extra }) as LabEvent;

describe("lab event batch (the server's door)", () => {
	it("keeps known small events, drops unknown kinds, oversize, say and junk, and counts them", () => {
		const b = parseLabEventBatch({ events: [ev("step", 1, { i: 1 }), ev("nope", 2), ev("say", 3, { text: "x" }), ev("action", 4, { what: "x".repeat(3000) }), "junk", { ...ev("chip", 5, { id: "a" }), v: 2 }] })!;
		assert.deepEqual(b.events.map((e) => e.kind), ["step"]);
		assert.equal(b.dropped, 5);
		assert.equal(parseLabEventBatch({}), null);
	});
	it("a batch is capped at 100 events", () => {
		const b = parseLabEventBatch({ events: Array.from({ length: 150 }, (_, i) => ev("step", i, { i })) })!;
		assert.equal(b.events.length, 100);
		assert.equal(b.dropped, 50);
	});
	it("only a gate answer marks a batch as waking", () => {
		assert.equal(hasGateAnswer([ev("slider", 1, { id: "s", value: 2, i: 0 }), ev("step", 2, { i: 1 }), ev("toggle", 3, { id: "t", on: true, i: 0 }), ev("chip", 4, { id: "c" })]), false);
		assert.equal(hasGateAnswer([ev("step", 1, { i: 1 }), ev("gate", 2, { gate: "g1", value: "3", i: 0 })]), true);
	});
});

describe("lab event store", () => {
	it("appends per chat, reads back in order, rejects unsafe chat ids, and stays bounded", () => {
		const id = `chat-${Date.now()}`;
		assert.equal(appendLabEvents("../evil", [ev("step", 1)]), false);
		assert.equal(appendLabEvents(id, [ev("step", 1, { i: 1 }), ev("step", 2, { i: 2 })]), true);
		assert.deepEqual(readLabEvents(id).map((e) => e.t), [1, 2]);
		for (let i = 0; i < 7; i++) appendLabEvents(id, Array.from({ length: 100 }, (_, k) => ev("slider", 100 + i * 100 + k, { id: "s", value: k, i: 0 })));
		const n = fs.readFileSync(eventsFile(id), "utf8").split("\n").filter(Boolean).length;
		assert.ok(n <= 600 && n >= 400, `bounded, got ${n}`);
		assert.equal(readLabEvents(id).at(-1)!.t, 100 + 6 * 100 + 99, "the newest events survive");
		fs.rmSync(eventsFile(id), { force: true });
	});
});

describe("lab trace", () => {
	it("is at most 3 lines and every press shows up", () => {
		const t = labTrace([
			ev("ready", 1, { n: 0 }), ev("step", 2, { i: 1 }), ev("step", 3, { i: 2 }), ev("back", 4, { i: 1 }),
			ev("slider", 5, { id: "fov", value: 30, i: 1 }), ev("slider", 6, { id: "fov", value: 60, i: 1 }),
			ev("toggle", 7, { id: "cull", on: true, i: 1 }), ev("chip", 8, { id: "tilted" }),
			ev("action", 9, { what: "dragged corner B", value: "(2,3)" }), ev("gate", 10, { gate: "g1", value: "12", i: 1 }), ev("say", 11, { text: "NOW" }),
		]);
		assert.ok(t.length <= 3 && t.length >= 2);
		const all = t.join(" ");
		assert.match(all, /stepped 2 forward and 1 back, now at step 1/);
		assert.match(all, /fov=60/);
		assert.match(all, /cull on/);
		assert.match(all, /tilted/);
		assert.match(all, /dragged corner B/);
		assert.match(all, /g1 = "12"/);
		assert.doesNotMatch(all, /NOW/);
		assert.deepEqual(labTrace([]), []);
	});
	it("labTraceFor reads the chat's stored events, only those since the step began", () => {
		const id = `trace-${Date.now()}`;
		appendLabEvents(id, [ev("step", 1000, { i: 1 }), ev("chip", 5000, { id: "late" })]);
		assert.match(labTraceFor(id)!, /late/);
		assert.match(labTraceFor(id, new Date(3000).toISOString())!, /scenarios: late/);
		assert.doesNotMatch(labTraceFor(id, new Date(3000).toISOString())!, /stepped/);
		assert.equal(labTraceFor(id, new Date(9000).toISOString()), undefined);
		fs.rmSync(eventsFile(id), { force: true });
	});
});

describe("gate grading", () => {
	const spec = {
		gates: [{ id: "g1", atStage: "RASTER", prompt: "p", answer: { kind: "number", tolerance: 1 } }, { id: "g2", atStage: "FRAG", prompt: "p", answer: { kind: "choice", options: ["a", "b"] } }, { id: "g3", atStage: "MANY", prompt: "p", answer: { kind: "number" } }],
		truth: [{ params: {}, at: "RASTER", expect: { cells: 12 } }, { params: {}, at: "FRAG", expect: { winner: "B" } }, { params: {}, at: "MANY", expect: { a: 1, b: 2 } }],
	} as unknown as LabSpec;
	it("grades when the hand-worked case at the stage has one value, else says unknown", () => {
		assert.equal(gradeGate(spec, "g1", "13"), true);
		assert.equal(gradeGate(spec, "g1", "20"), false);
		assert.equal(gradeGate(spec, "g2", " b "), true);
		assert.equal(gradeGate(spec, "g3", "1"), null);
		assert.equal(gradeGate(spec, "nope", "1"), null);
		assert.equal(gradeGate(undefined, "g1", "1"), null);
	});
});

describe("the frame's batcher: only a gate answer starts a turn", () => {
	const make = () => {
		const timers: (() => void)[] = [];
		const posted: LabEvent[][] = [];
		const woke: LabEvent[] = [];
		const b = createLabEventBatcher({ post: async (e) => { posted.push(e); }, onGate: (e) => woke.push(e), setTimer: (fn) => timers.push(fn), clearTimer: () => {} });
		return { b, timers, posted, woke };
	};
	it("steps, toggles and sliders are batched on the timer and wake nothing", async () => {
		const { b, timers, posted, woke } = make();
		b.push(ev("step", 1, { i: 1 })); b.push(ev("slider", 2, { id: "s", value: 1, i: 1 })); b.push(ev("toggle", 3, { id: "t", on: true, i: 1 })); b.push(ev("say", 4, { text: "x" }));
		assert.equal(posted.length, 0);
		assert.equal(timers.length, 1, "one timer for the whole batch");
		await b.flush();
		assert.equal(posted.length, 1);
		assert.deepEqual(posted[0]!.map((e) => e.kind), ["step", "slider", "toggle"]);
		assert.equal(woke.length, 0);
	});
	it("a gate answer flushes at once with the earlier presses, then wakes exactly one turn", async () => {
		const { b, posted, woke } = make();
		b.push(ev("step", 1, { i: 1 }));
		b.push(ev("gate", 2, { gate: "g1", value: "12", i: 1 }));
		await new Promise((r) => setTimeout(r, 5));
		assert.equal(posted.length, 1);
		assert.deepEqual(posted[0]!.map((e) => e.kind), ["step", "gate"]);
		assert.equal(woke.length, 1);
		assert.equal(gateAnswerText(woke[0]!), 'My answer to "g1" in the lab: 12');
	});
	it("a failing post never throws into the lab", async () => {
		const b = createLabEventBatcher({ post: async () => { throw new Error("offline"); }, onGate: () => {}, setTimer: () => 0, clearTimer: () => {} });
		b.push(ev("step", 1, { i: 1 }));
		await b.flush();
	});
});
