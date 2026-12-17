/** StudyFlow's today and now caches: an expired entry answers at once with one background refresh; a missing one waits. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

// Its own data folder: it saves a StudyFlow address, and other test files in this run share the default one.
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-swr-"));
const { studyflowToday, studyflowQuick, readStudyNow, saveStudyflowSettings, localDay, isForDay, rangeForDay } = await import("../src/server/studyflow.ts");
const EXEC = "https://script.google.com/macros/s/AKfycbzTEST/exec";
type Mem = { cache: { at: number; value: unknown } | null; nowCache: { at: number; value: unknown } | null; refreshing: Promise<unknown> | null; nowRefreshing: Promise<unknown> | null };
const mem = () => (globalThis as typeof globalThis & { __lhStudyflow?: Mem }).__lhStudyflow!;
/** Nothing read before is on disk: a missing entry is a true miss. */
const noSnapshot = () => fs.rmSync(path.join(process.env.LH_DATA_DIR!, "studyflow", "last-today.json"), { force: true });
const tick = () => new Promise((r) => setImmediate(r));

describe("StudyFlow stale-while-revalidate", () => {
	const realFetch = globalThis.fetch;
	let calls: string[] = [];
	let held: Array<() => void> = [];
	let gateOpen = false;
	/** While the gate is shut every StudyFlow call stays pending, so "answered at once" is observable. Opening it releases them all. */
	const openGate = () => { gateOpen = true; for (const r of held) r(); held = []; };
	const shutGate = () => { gateOpen = false; calls = []; };

	before(() => {
		saveStudyflowSettings({ execUrl: EXEC });
		globalThis.fetch = (async (input: string | URL | Request) => {
			calls.push(new URL(String(input)).searchParams.get("action") ?? "");
			if (!gateOpen) await new Promise<void>((r) => { held.push(r); });
			return new Response("{}", { status: 200 });
		}) as typeof fetch;
	});
	after(() => {
		openGate();
		globalThis.fetch = realFetch;
		saveStudyflowSettings({});
	});

	it("an expired today entry is returned at once, and concurrent callers start exactly one refresh", async () => {
		shutGate();
		const stale = { connected: true, ok: true, day: localDay(new Date()), blocks: [{ id: "old" }], work: [], exams: [], courses: [], courseFolders: {}, outbox: 0 };
		mem().cache = { at: Date.now() - 200_000, value: stale };
		mem().refreshing = null;

		const [a, b] = await Promise.all([studyflowToday(false), studyflowToday(false)]);
		assert.equal((a as { blocks: unknown[] }).blocks.length, 1);
		assert.equal((b as { blocks: unknown[] }).blocks.length, 1);
		await tick();
		assert.equal(calls.filter((c) => c === "get_cockpit_state").length, 1);
		openGate();
	});

	it("an expired now entry is returned at once, with one background read", async () => {
		await tick();
		shutGate();
		mem().nowCache = { at: Date.now() - 60_000, value: { label: "Old timer" } };
		mem().nowRefreshing = null;
		const got = await readStudyNow();
		assert.deepEqual(got, { label: "Old timer" });
		await readStudyNow();
		await tick();
		assert.equal(calls.filter((c) => c === "study_now_get").length, 1);
		openGate();
	});

	it("a missing entry waits for the read", async () => {
		await tick();
		shutGate();
		noSnapshot();
		mem().cache = null;
		mem().refreshing = null;
		let done = false;
		const p = studyflowToday(false).then((v) => { done = true; return v; });
		await tick();
		assert.equal(done, false);
		openGate();
		await p;
		assert.equal(done, true);
	});

	it("a read made for yesterday is never served as today: it is a miss that waits", async () => {
		await tick();
		shutGate();
		const yesterday = new Date(Date.now() - 86_400_000);
		noSnapshot();
		mem().cache = { at: Date.now() - 1000, value: { connected: true, ok: true, day: localDay(yesterday), blocks: [{ id: "paper" }], work: [], exams: [], courses: [], courseFolders: {}, outbox: 0 } };
		mem().refreshing = null;
		let settled = false;
		const p = studyflowToday(false).then((v) => { settled = true; return v; });
		await tick();
		assert.equal(settled, false, "must wait for a fresh read, not answer with yesterday's blocks");
		assert.equal(studyflowQuick().value, null, "quick shows nothing rather than yesterday's day");
		openGate();
		const got = await p;
		assert.equal((got as { blocks: unknown[] }).blocks.some((b) => (b as { id: string }).id === "paper"), false);
	});

	it("cold memory with today's plan on disk answers at once with that plan and reads again in the background (F-A-14)", async () => {
		await tick();
		shutGate();
		mem().cache = null;
		mem().refreshing = null;
		const file = path.join(process.env.LH_DATA_DIR!, "studyflow", "last-today.json");
		const alt = path.join(process.env.LH_DATA_DIR!, "last-today.json");
		const target = fs.existsSync(path.dirname(file)) ? file : alt;
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, JSON.stringify({ connected: true, ok: true, day: localDay(new Date()), blocks: [{ id: "plan", endMs: 0 }], work: [], exams: [], courses: [], courseFolders: {}, outbox: 0 }));
		let done = false;
		const p = studyflowToday(false).then((v) => { done = true; return v; });
		await tick();
		assert.equal(done, true, "the plan the learner already has is not held behind a slow read");
		const got = (await p) as { blocks: { id: string }[]; refreshing?: boolean };
		assert.equal(got.blocks[0]!.id, "plan");
		assert.equal(got.refreshing, true);
		assert.equal(calls.filter((c) => c === "get_cockpit_state").length, 1, "and one read starts in the background");
		openGate();
		await tick();
		fs.rmSync(target, { force: true });
	});

	it("day boundary: the stamp is the local date, 23:59 and 00:01 differ; an unstamped snapshot uses its fetch time", () => {
		const late = new Date(2026, 10, 6, 23, 59), early = new Date(2026, 10, 7, 0, 1);
		assert.equal(localDay(late), "2026-11-06");
		assert.equal(localDay(early), "2026-11-07");
		const v = { connected: true, ok: true, day: "2026-11-06", blocks: [], work: [], exams: [], courses: [], courseFolders: {}, outbox: 0 };
		assert.equal(isForDay(v, late), true);
		assert.equal(isForDay(v, early), false);
		assert.equal(isForDay({ ...v, day: undefined, fetchedAt: late.toISOString() }, early), false);
	});

	it("a calendar read yesterday keeps past blocks but drops today's and later plan", () => {
		const now = new Date(2026, 10, 7, 9, 0);
		const at = (d: number, h: number) => new Date(2026, 10, d, h).getTime();
		const blocks = [{ startMs: at(6, 12) }, { startMs: at(7, 12) }, { startMs: at(8, 12) }];
		assert.equal(rangeForDay(blocks, at(6, 20), now).length, 1);
		assert.equal(rangeForDay(blocks, at(7, 8), now).length, 3);
	});
});
