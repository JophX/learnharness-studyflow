/**
 * A StudyFlow write is never left uncertain (9 Nov 2026, chat_mw8lhqzy: create_event "MB: ROS with mate" timed out at 25 s,
 * the event WAS created and StudyFlow replanned, and the assistant told the learner it had failed and to go check):
 *   - a write whose answer is lost is read back (bounded) and the tool says what is true: done, and what StudyFlow moved
 *   - a write that verifiably did not land is sent once more, never blindly twice
 *   - StudyFlow down: said so, with what is known, and never "go check"
 *   - after a write or a replan, calendar_range never mixes old and new blocks, and shows the learner's own events
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sfverify-"));
const sf = await import("../src/server/studyflow.ts");
const act = await import("../src/server/studyflow-actions.ts");
const { calendarText } = await import("../src/server/companion.ts");
const EXEC = "https://script.google.com/macros/s/AKfycbzVERIFY/exec";

type E = { id: string; title: string; startMs: number; endMs: number; type: string };
const day0 = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 1); return d.getTime(); })(); // tomorrow
const at = (h: number, m = 0) => day0 + (h * 60 + m) * 60_000;
const ymd = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const local = (ms: number) => `${ymd(ms)}T${String(new Date(ms).getHours()).padStart(2, "0")}:${String(new Date(ms).getMinutes()).padStart(2, "0")}`;

// The day of 9 Nov, before and after the ROS event (ids as StudyFlow gave them: a replan re-creates blocks under new ids).
const BEFORE: E[] = [
	{ id: "n8f", title: "🎯 Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection", startMs: at(8), endMs: at(10, 50), type: "study_block" },
	{ id: "88s", title: "🎯 Deep Work · CG: Project - Part 1: Learn: OpenGL 4.5 pipeline and GLFW", startMs: at(13, 15), endMs: at(15, 5), type: "study_block" },
	{ id: "5cl", title: "🎯 Deep Work · CG: Project - Part 1: Learn: Modern C++17 memory and structures", startMs: at(15, 15), endMs: at(16, 5), type: "study_block" },
];
const AFTER: E[] = [
	{ id: "hlp", title: "🎯 Deep Work · CG: Project - Part 1: Learn: OpenGL 4.5 pipeline and GLFW", startMs: at(8), endMs: at(9, 50), type: "study_block" },
	{ id: "hrk", title: "🎯 Deep Work · CG: Project - Part 1: Learn: Modern C++17 memory and structures", startMs: at(10), endMs: at(10, 50), type: "study_block" },
	{ id: "1bu", title: "MB: ROS with mate", startMs: at(13), endMs: at(15), type: "personal" },
	{ id: "asf", title: "🎯 Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection", startMs: at(15, 15), endMs: at(19, 5), type: "study_block" },
];

let cal: E[] = [];
let epoch = "e1";
let calls: string[] = [];
/** How create_event behaves: land and answer, land and hang (the 9 Nov case), hang without landing, or land on the 2nd try. */
let mode: "ok" | "land-hang" | "hang" | "hang-then-ok" = "ok";
let down = false;
let createdTimes = 0;
const reply = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
const A = (name: string, kind: string, params: string[]) => ({ name, aliases: [], kind, params });
const CATALOG = [
	A("create_event", "write", ["category", "course", "endTime", "hours", "skipEngine", "startTime", "title"]),
	A("inspect_calendar_events", "read", ["from", "to"]),
	A("get_cockpit_state", "read", ["startDateMs", "endDateMs"]),
	A("data_epoch", "read", []),
	A("delete_event", "destructive", ["eventId"]),
];
let deleted: Array<{ eventId: unknown; key?: string }> = [];
let allowDelete = false;
const hang = (signal: AbortSignal | null | undefined) => new Promise<Response>((_, reject) => {
	const fail = () => reject(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }));
	if (signal?.aborted) fail(); else signal?.addEventListener("abort", fail, { once: true });
});
const land = () => { cal = AFTER.map((e) => ({ ...e })); epoch = `e${++createdTimes + 1}`; };

describe("a StudyFlow write is checked, never guessed", () => {
	const realFetch = globalThis.fetch;
	before(() => {
		sf.saveStudyflowSettings({ execUrl: EXEC });
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const u = new URL(String(input));
			const sent = init?.body ? (JSON.parse(String(init.body)) as { action?: string; params?: Record<string, unknown>; key?: string }) : undefined;
			const action = u.searchParams.get("action") ?? sent?.action ?? "";
			calls.push(action);
			if (down && action !== "describe_actions") throw new TypeError("fetch failed");
			switch (action) {
				case "describe_actions": return reply({ ok: true, actions: CATALOG });
				case "data_epoch": return reply({ ok: true, dataEpoch: epoch });
				case "inspect_calendar_events": {
					const from = Date.parse(u.searchParams.get("from")!), to = Date.parse(u.searchParams.get("to")!);
					return reply({ status: "success", dataEpoch: epoch, events: cal.filter((e) => e.startMs < to && e.endMs > from).map((e) => ({ id: e.id, title: e.title, start: new Date(e.startMs).toISOString(), end: new Date(e.endMs).toISOString(), isAllDay: false })) });
				}
				case "get_cockpit_state": {
					const from = Number(u.searchParams.get("startDateMs") ?? 0), to = Number(u.searchParams.get("endDateMs") ?? Infinity);
					return reply({ dataEpoch: epoch, dayStream: cal.filter((e) => e.startMs < to && e.endMs > from).map((e) => ({ ...e, course: e.title.includes("CG") ? "CG" : e.type === "personal" ? "Personal" : "MB" })), openTasks: [], flightPlan: [] });
				}
				case "create_event": {
					if (mode === "ok") { land(); return reply({ status: "success", eventId: "1bu", title: u.searchParams.get("title") }); }
					if (mode === "land-hang") { land(); return hang(init?.signal); }
					if (mode === "hang-then-ok" && createdTimes === 0 && !calls.slice(0, -1).includes("create_event")) return hang(init?.signal);
					if (mode === "hang-then-ok") { land(); return reply({ status: "success", eventId: "1bu" }); }
					return hang(init?.signal);
				}
				case "delete_event": {
					if (!allowDelete) return reply({ status: "forbidden", error: "Unauthorized" });
					deleted.push({ eventId: sent?.params?.eventId });
					return reply({ status: "success", deleted: true, message: "Removed it." });
				}
				default: return reply({ status: "error", message: `Unknown action: ${action}` });
			}
		}) as typeof fetch;
		act.TIMEOUTS.replan = 60; act.TIMEOUTS.write = 60;
		act.VERIFY.gapMs = 5;
	});
	after(() => { globalThis.fetch = realFetch; sf.saveStudyflowSettings({}); });
	beforeEach(() => {
		cal = BEFORE.map((e) => ({ ...e })); epoch = "e1"; calls = []; mode = "ok"; down = false; createdTimes = 0; deleted = [];
		act.resetCatalog(); sf.dropStudyflowCaches();
		fs.rmSync(path.join(process.env.LH_DATA_DIR!, "studyflow", "ai-calls.json"), { force: true });
	});
	const ros = () => ({ title: "MB: ROS with mate", course: "MB", startTime: local(at(13)), endTime: local(at(15)), hours: 2, category: "study" });

	it("the 9 Nov case: the answer times out but the event landed: read back, said done, with what StudyFlow replanned", async () => {
		mode = "land-hang";
		const said = await act.runAction("create_event", ros());
		assert.match(said, /^Added "MB: ROS with mate" [^.]*13:00–15:00/);
		assert.match(said, /did not answer within/);
		assert.match(said, /"MB: ROS with mate" is on the calendar/);
		assert.match(said, /StudyFlow replanned/);
		assert.match(said, /CG: Project - Part 1: Learn: OpenGL 4\.5 pipeline and GLFW moved [^;]*13:15–15:05 → [^;]*08:00–09:50/);
		assert.match(said, /MB: Assignment 2- Scientific papers \(10p\): Paper selection moved [^;]*08:00–10:50 → [^;]*15:15–19:05/);
		assert.match(said, /No overlaps left/);
		assert.doesNotMatch(said, /not sure|check (it|that|StudyFlow)|open StudyFlow/i);
		assert.equal(calls.filter((c) => c === "create_event").length, 1, "never sent twice when it landed");
	});

	it("a slow write verified as landed is undoable: its undo entry holds the id the read-back found (F-F-03)", async () => {
		mode = "land-hang";
		const said = await act.runAction("create_event", ros(), true, "chat-slow");
		assert.match(said, /is on the calendar/);
		assert.match(said, /remove it in StudyFlow/);
		assert.doesNotMatch(said, /cannot be undone/);
		// StudyFlow keeps its deletes admin-only: said plainly, never "Nothing to undo", and no key is involved
		const noKey = await act.undoLast("chat-slow");
		assert.match(noKey, /does not let this app delete/);
		assert.doesNotMatch(noKey, /Nothing to undo|key/);
		assert.equal(deleted.length, 0);
		allowDelete = true;
		try {
			assert.match(await act.undoLast("chat-slow"), /Undone/);
			assert.deepEqual(deleted, [{ eventId: "1bu" }], "exactly the event the read-back found");
		} finally { allowDelete = false; }
	});

	it("a write that answers says what StudyFlow moved, from a fresh read before and after", async () => {
		const said = await act.runAction("create_event", ros());
		assert.match(said, /Added "MB: ROS with mate"/);
		assert.match(said, /OpenGL 4\.5 pipeline and GLFW moved [^;]*13:15–15:05 → [^;]*08:00–09:50/);
		assert.match(said, /No overlaps left/);
	});

	it("a write that verifiably did not land is sent once more, and the answer says so", async () => {
		mode = "hang-then-ok";
		const said = await act.runAction("create_event", ros());
		assert.match(said, /read back it had not landed; it was sent once more and StudyFlow confirmed it/);
		assert.equal(calls.filter((c) => c === "create_event").length, 2);
	});

	it("never landing: checked, sent once more, then 'not done' with the reason; nothing duplicated, and it may be asked again", async () => {
		mode = "hang";
		const said = await act.runAction("create_event", ros());
		assert.match(said, /^Not done \(checked\)/);
		assert.match(said, /no "MB: ROS with mate"/);
		assert.equal(calls.filter((c) => c === "create_event").length, 2, "one retry, no loop");
		mode = "ok";
		assert.match(await act.runAction("create_event", ros()), /Added/, "a verified failure does not block the next try");
	});

	it("StudyFlow down: said plainly with what is known, no 'go check', and a repeat is not sent blindly", async () => {
		await act.loadCatalog(true);
		down = true;
		const said = await act.runAction("create_event", ros());
		assert.match(said, /^Not confirmed: the call to StudyFlow failed/);
		assert.match(said, /do not send them to check/);
		await assert.rejects(act.runAction("create_event", ros()), /Not repeated/);
	});

	it("a repeat of a write that landed is answered from a read, not sent again", async () => {
		mode = "land-hang";
		await act.runAction("create_event", ros());
		const again = await act.runAction("create_event", ros());
		assert.match(again, /^Already done/);
		assert.equal(calls.filter((c) => c === "create_event").length, 1);
	});

	it("the timeout fits the action: replanning writes get the long one", async () => {
		const cat = await act.loadCatalog(true);
		const ce = cat.actions.find((a) => a.name === "create_event")!;
		assert.equal(act.replansOf(ce), true);
		assert.equal(act.timeoutOf(ce), act.TIMEOUTS.replan);
		assert.equal(act.timeoutOf(cat.actions.find((a) => a.name === "inspect_calendar_events")!), act.TIMEOUTS.read);
	});

	// calendar_range after a replan
	it("never mixes the old blocks with the new ones, and shows the learner's own event (the 9 Nov mixed list)", async () => {
		sf.dropStudyflowCaches();
		cal = AFTER.map((e) => ({ ...e }));
		const staleSource = {
			// What the app's own day cache still held from before the replan: the old blocks under their old ids.
			range: async () => ({ blocks: BEFORE.map((e) => ({ ...e, course: e.title.includes("CG") ? "CG" : "MB", durationMin: 60, kind: "study" as const, isPast: false, isActive: false })), stale: false, connected: true }),
			work: () => [],
		};
		const text = await calendarText(ymd(day0), ymd(day0), staleSource);
		assert.doesNotMatch(text, /13:15-15:05/, "the old CG block is gone");
		assert.doesNotMatch(text, /08:00-10:50/, "the old MB block is gone");
		assert.match(text, /08:00–09:50 [^|]*\| study \| CG/);
		assert.match(text, /13:00–15:00 [^|]*\| event \| [^|]+\| MB: ROS with mate \| fixed/);
		assert.equal((text.match(/OpenGL/g) ?? []).length, 1, "one OpenGL block, not two");
	});

	it("a range read that was on its way when the caches dropped does not refill them with the plan from before", async () => {
		const from = day0, to = day0 + 86_400_000;
		cal = BEFORE.map((e) => ({ ...e }));
		sf.dropStudyflowCaches();
		const first = sf.studyflowRangeFor(from, to); // in flight
		sf.dropStudyflowCaches(); // our own write lands meanwhile
		await first;
		cal = AFTER.map((e) => ({ ...e }));
		const next = await sf.studyflowRangeFor(from, to);
		assert.ok(next.blocks.some((b) => b.id === "hlp"), "read again, not served the pre-write answer");
		assert.ok(!next.blocks.some((b) => b.id === "88s"));
	});
});
