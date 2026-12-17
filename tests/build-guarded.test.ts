/** The build guard's logic only: a fake child and a fake commit-charge reader; no build is ever run. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import { guard } from "../scripts/build-guarded.mjs";

function run(readings: number[], exitAfterTicks?: number, exitCode = 0) {
	const child = Object.assign(new EventEmitter(), { pid: 4242 });
	const killed: number[] = [];
	let i = 0, tickFn: () => void = () => {};
	const p = guard({
		child, killTree: (pid: number) => { killed.push(pid); child.emit("exit", 1); },
		readCommitPct: () => readings[Math.min(i++, readings.length - 1)],
		readTreeRssMb: () => 100 * i,
		setTimer: ((f: () => void) => { tickFn = f; return 0; }) as unknown as typeof setInterval /* fake timer */, clearTimer: () => {},
	});
	return { child, killed, p, tick: () => tickFn(), ticks: i, exitAfterTicks, exitCode };
}

describe("the build guard", () => {
	it("kills the whole tree at once when commit passes the limit and reports a non-zero abort", async () => {
		const t = run([60, 70, 86, 50]);
		t.tick(); t.tick();
		const r = await t.p;
		assert.deepEqual(t.killed, [4242]);
		assert.equal(r.aborted, true);
		assert.equal(r.code, 1);
		assert.equal(r.peakCommitPct, 86);
		assert.equal(r.abortedAtPct, 86);
	});
	it("lets a build that stays under the limit finish, with peaks recorded", async () => {
		const t = run([40, 62, 55]);
		t.tick(); t.tick();
		t.child.emit("exit", 0);
		const r = await t.p;
		assert.deepEqual(t.killed, []);
		assert.equal(r.aborted, false);
		assert.equal(r.code, 0);
		assert.equal(r.peakCommitPct, 62);
		assert.ok(r.peakRssMb >= 200);
	});
	it("passes a failing build's exit code through", async () => {
		const t = run([40]);
		t.child.emit("exit", 3);
		assert.equal((await t.p).code, 3);
	});
	it("exactly the default limit (77%) is allowed", async () => {
		const t = run([77]);
		t.child.emit("exit", 0);
		assert.equal((await t.p).aborted, false);
	});
});
