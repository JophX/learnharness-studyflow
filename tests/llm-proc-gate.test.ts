import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach, describe, it } from "node:test";
import { acquireLlmProc, gatedSpawn, llmProcGate, llmProcLimit, runAsBackgroundLlm, setCommitReader } from "../src/agent/llm-proc-gate.ts";
import { withFeature } from "../src/agent/call-guard.ts";
import { createClaudeLauncher } from "../src/agent/claude-code/launch.ts";

const tick = () => new Promise((r) => setTimeout(r, 5));
afterEach(() => { delete process.env.LH_MAX_BG_LLM_PROCS; delete process.env.LH_BG_LLM_COMMIT_SECOND; setCommitReader(null); const g = llmProcGate(); g.active = 0; g.queue.length = 0; if (g.timer) { clearInterval(g.timer); delete g.timer; } });

describe("background claude process gate", () => {
	it("unset or 0 means unlimited: no waiting, nothing counted", async () => {
		assert.equal(llmProcLimit(), 0);
		const rels = await Promise.all([acquireLlmProc(), acquireLlmProc(), acquireLlmProc()]);
		assert.equal(llmProcGate().active, 0);
		rels.forEach((r) => r());
		process.env.LH_MAX_BG_LLM_PROCS = "0";
		assert.equal(llmProcLimit(), 0);
		process.env.LH_MAX_BG_LLM_PROCS = "2";
		assert.equal(llmProcLimit(), 2);
	});
	it("cap 1 serialises two calls, FIFO", async () => {
		const order: string[] = [];
		const run = async (name: string, ms: number) => { const rel = await acquireLlmProc(undefined, 1); order.push(`${name}+`); await new Promise((r) => setTimeout(r, ms)); order.push(`${name}-`); rel(); };
		await Promise.all([run("a", 20), run("b", 1), run("c", 1)]);
		assert.deepEqual(order, ["a+", "a-", "b+", "b-", "c+", "c-"]);
		assert.equal(llmProcGate().active, 0);
	});
	it("a release is exactly once: a second call frees nothing more", async () => {
		const r1 = await acquireLlmProc(undefined, 1);
		let got2 = false, got3 = false;
		const p2 = acquireLlmProc(undefined, 1).then((r) => { got2 = true; return r; });
		const p3 = acquireLlmProc(undefined, 1).then((r) => { got3 = true; return r; });
		r1(); r1(); r1();
		await tick();
		assert.equal(got2, true);
		assert.equal(got3, false, "the double release must not hand the permit to the third");
		(await p2)();
		await tick();
		assert.equal(got3, true);
		(await p3)();
		assert.equal(llmProcGate().active, 0);
		assert.equal(llmProcGate().queue.length, 0);
	});
	it("an abort while queued rejects and leaks no permit", async () => {
		const r1 = await acquireLlmProc(undefined, 1);
		const ac = new AbortController();
		const queued = acquireLlmProc(ac.signal, 1);
		const third = acquireLlmProc(undefined, 1);
		ac.abort();
		await assert.rejects(queued, (e: Error) => e.name === "AbortError");
		r1();
		(await third)();
		assert.equal(llmProcGate().active, 0, "the dead ticket was skipped and nothing leaked");
		await assert.rejects(acquireLlmProc(AbortSignal.abort(), 1), (e: Error) => e.name === "AbortError");
		assert.equal(llmProcGate().active, 0);
	});
	it("gatedSpawn holds the permit for the child's life and releases on exit, error, or a failed spawn, once", async () => {
		const child = () => new EventEmitter() as EventEmitter & { once: EventEmitter["once"] };
		const c1 = child();
		await gatedSpawn(undefined, () => c1, 1);
		assert.equal(llmProcGate().active, 1);
		c1.emit("exit"); c1.emit("close");
		assert.equal(llmProcGate().active, 0);
		const c2 = child();
		await gatedSpawn(undefined, () => c2, 1);
		c2.emit("error");
		assert.equal(llmProcGate().active, 0);
		await assert.rejects(gatedSpawn(undefined, () => { throw new Error("spawn failed"); }, 1));
		assert.equal(llmProcGate().active, 0);
	});
	it("the launcher gates a background run's process, never a foreground one, and not a run nested under a live one", async () => {
		process.env.LH_MAX_BG_LLM_PROCS = "1";
		const procs: EventEmitter[] = [];
		const launch = createClaudeLauncher({ findBinary: () => "claude", readVersion: async () => "99.0.0", spawnProcess: (() => { const p = new EventEmitter(); procs.push(p); return p; }) as never });
		const opts = { cwd: ".", env: {} } as never;
		// foreground: not gated, any number
		await launch(["a"], opts); await launch(["b"], opts);
		assert.equal(llmProcGate().active, 0);
		// two background runs: the second waits for the first process to end
		let secondStarted = false;
		let nestedStarted = false;
		const first = runAsBackgroundLlm(async () => {
			await launch(["c"], opts);
			assert.equal(llmProcGate().active, 1);
			// a run nested under this live process is not gated (it would deadlock at cap 1)
			await runAsBackgroundLlm(async () => { await launch(["nested"], opts); nestedStarted = true; });
			return "first";
		});
		await first;
		assert.equal(nestedStarted, true);
		const second = runAsBackgroundLlm(async () => { await launch(["d"], opts); secondStarted = true; });
		await tick();
		assert.equal(secondStarted, false, "cap 1: waits while the first background process lives");
		procs[procs.length - 2]!.emit("exit"); // the first background process (c); nested spawned after it
		await second;
		assert.equal(secondStarted, true);
		procs[procs.length - 1]!.emit("exit");
		assert.equal(llmProcGate().active, 0);
	});
	it("judge calls (step-advance, claims) jump ahead of queued long runs; FIFO within each lane; no preemption", async () => {
		const holder = await acquireLlmProc(undefined, 1);
		const order: string[] = [];
		const take = (name: string, feature?: string) => (feature ? withFeature(feature, name, () => acquireLlmProc(undefined, 1)) : acquireLlmProc(undefined, 1)).then((r) => { order.push(name); r(); });
		const all = [take("plan1", "lesson-plan"), take("extract"), take("judge1", "step-advance"), take("plan2", "lesson-plan"), take("judge2", "claims-check")];
		await tick();
		assert.deepEqual(order, [], "the running holder is not preempted");
		holder();
		await Promise.all(all);
		assert.deepEqual(order, ["judge1", "judge2", "plan1", "extract", "plan2"]);
		assert.equal(llmProcGate().active, 0);
	});
	it("cap 2: the second permit is granted only under the commit limit; at or above it the cap is 1 for new grants", async () => {
		process.env.LH_BG_LLM_COMMIT_SECOND = "72";
		setCommitReader(async () => 60);
		const a = await acquireLlmProc(undefined, 2);
		const b = await acquireLlmProc(undefined, 2);
		assert.equal(llmProcGate().active, 2, "under 72: two at once");
		a(); b();
		setCommitReader(async () => 74);
		const c = await acquireLlmProc(undefined, 2);
		let gotD = false;
		const pd = acquireLlmProc(undefined, 2).then((r) => { gotD = true; return r; });
		await tick();
		assert.equal(gotD, false, "at 74 the second waits");
		c();
		const d = await pd;
		assert.equal(llmProcGate().active, 1);
		d();
		assert.equal(llmProcGate().active, 0);
	});
	it("an unreadable commit counts as high; a queued second starts once the commit falls", async () => {
		let pct: number | null = null;
		setCommitReader(async () => pct, 10);
		const a = await acquireLlmProc(undefined, 2);
		let got = false;
		const pb = acquireLlmProc(undefined, 2).then((r) => { got = true; return r; });
		await tick();
		assert.equal(got, false);
		pct = 50;
		await new Promise((r) => setTimeout(r, 60));
		assert.equal(got, true, "the re-check handed it over without a release");
		(await pb)(); a();
		assert.equal(llmProcGate().active, 0);
	});
});
