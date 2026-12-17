/**
 * Sandbox mock StudyFlow (scripts/sandbox.mjs): the raw calendar read, scoped modes, replans, duplicates, scenarios.
 * Pure state tests on the exported functions; no server or network.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import * as sbx from "../scripts/sandbox.mjs";

const mk = () => sbx.createMockState({ dataDir: path.resolve("data") });
const ok = (st: any, action: string, p: any = {}) => sbx.answer(st, { mode: "ok" }, action, p, undefined);
const day = (h: number, m = 0, plus = 0) => { const d = new Date(); d.setDate(d.getDate() + plus); d.setHours(h, m, 0, 0); return d; };

describe("inspect_calendar_events (E9)", () => {
	it("serves the bridge's readWindow shape and filters by window", () => {
		const st = mk();
		const r = ok(st, "inspect_calendar_events", { from: day(0).toISOString(), to: day(23, 59, 6).toISOString() });
		assert.equal(r.body.status, "success");
		assert.equal(typeof r.body.dataEpoch, "number");
		assert.ok(r.body.events.length > 0);
		for (const e of r.body.events) assert.ok(e.id && e.title && e.start && e.end && typeof e.isAllDay === "boolean");
		const none = ok(st, "inspect_calendar_events", { from: "2001-01-01T00:00:00Z", to: "2001-01-02T00:00:00Z" });
		assert.equal(none.body.events.length, 0);
	});
	it("shows a created event before and after, so a landed write is visible", () => {
		const st = mk();
		const w = { from: day(0).toISOString(), to: day(23, 59, 1).toISOString() };
		const before = ok(st, "inspect_calendar_events", w).body.events.length;
		const c = ok(st, "create_event", { title: "Dentist", startTime: day(3, 0, 1).toISOString(), endTime: day(4, 0, 1).toISOString() });
		assert.equal(c.body.status, "success");
		const after = ok(st, "inspect_calendar_events", w).body.events;
		assert.equal(after.length, before + 1);
		assert.ok(after.some((e: any) => e.title === "Dentist"));
	});
});

describe("modes (E2)", () => {
	it("parses scoped, one-shot and param rules", () => {
		let cfg: any = { mode: "ok" };
		cfg = sbx.applyModeSpec(cfg, "slow-write=5000-once:create_event");
		cfg = sbx.applyModeSpec(cfg, "refuse:add_task");
		cfg = sbx.applyModeSpec(cfg, "forbidden@courseId=CG");
		assert.equal(cfg.mode, "ok");
		assert.equal(cfg.rules.length, 3);
		assert.equal(sbx.pickMode(cfg, "create_event", {}, true).ms, 5000);
		assert.equal(sbx.pickMode(cfg, "get_courses", {}, false).mode, "ok");
		assert.equal(sbx.pickMode(cfg, "add_task", {}, true).mode, "refuse");
		assert.equal(sbx.pickMode(cfg, "x", { courseId: "CG" }, true).mode, "forbidden");
		assert.equal(sbx.pickMode(cfg, "x", { courseId: "MB" }, true).mode, "ok");
		const gone: string[] = [];
		sbx.pickMode(cfg, "create_event", {}, true, ((id: string) => gone.push(id)) as never);
		assert.equal(gone.length, 1);
		assert.deepEqual(sbx.applyModeSpec(cfg, "ok"), { mode: "ok", rules: [] });
		assert.throws(() => sbx.parseMode("bogus"));
	});
});

describe("duplicates (E8)", () => {
	it("flags the same action and params applied twice within the window", () => {
		const st = mk();
		const p = { title: "Gym", startTime: day(7, 0, 2).toISOString(), endTime: day(8, 0, 2).toISOString() };
		assert.equal(ok(st, "create_event", p).dup, false);
		assert.equal(ok(st, "create_event", p).dup, true);
		assert.equal(ok(st, "create_event", { ...p, title: "Gym 2" }).dup, false);
		assert.equal(ok(st, "create_event", { ...p, requestId: "abc" }).dup, true);
	});
});

describe("replan (E3)", () => {
	it("moves a colliding study block to a new id with the same title and keeps fixed events", () => {
		const st = mk();
		const study = [...st.blocks.values()].find((b: any) => (b.type ?? "study_block") === "study_block" && b.startMs > Date.now() && !b.locked);
		assert.ok(study);
		const c = ok(st, "create_event", { title: "Overlap", startTime: new Date(study.startMs).toISOString(), endTime: new Date(study.endMs).toISOString() });
		assert.equal(c.body.status, "success");
		assert.ok(!st.blocks.has(study.id), "the old id is gone");
		assert.ok([...st.blocks.values()].some((b: any) => b.title === study.title && b.id !== study.id), "same title, new id");
		assert.ok(st.blocks.has(c.body.eventId), "the fixed event stays");
	});
});

describe("scenarios and StudyFlow-side changes (E5, E7)", () => {
	it("lost course disappears from reads; reset restores", () => {
		const st = mk();
		const code = st.courses[0];
		sbx.scenario(st, `lost:${code}`);
		assert.ok(!sbx.view(st).courses.includes(code));
		sbx.scenario(st, "reset");
		assert.ok(sbx.view(st).courses.includes(code));
	});
	it("sf tick bumps the epoch and flips the block", () => {
		const st = mk();
		const b = [...st.blocks.values()].find((x: any) => (x.type ?? "study_block") === "study_block");
		const e = st.epoch;
		sbx.sfChange(st, "tick", [b.id]);
		assert.equal(st.blocks.get(b.id).status, "done");
		assert.equal(st.epoch, e + 1);
	});
	it("sf rename records a rename event", () => {
		const st = mk();
		sbx.sfChange(st, "rename", [st.courses[0], "Renamed"]);
		assert.equal(st.renames.length, 1);
		assert.equal(ok(st, "course_renames_get").body.renames[0].to, "Renamed");
	});
});

describe("seed-week (E4)", () => {
	it("writes 10 study blocks into last calendar week", () => {
		const st = mk();
		const s = sbx.seedWeek(st);
		assert.equal(s.blocks.length, 10);
		assert.ok(s.blocks.every((b: any) => b.endMs < Date.now()));
		assert.equal(s.done.length + s.missed.length, 10);
	});
});

describe("course writes (E6)", () => {
	it("renames a course and sets a policy", () => {
		const st = mk();
		const c = st.courses[0];
		assert.equal(ok(st, "rename_course", { course: c, name: "New name" }).body.status, "forbidden", "owner action without the key");
		assert.equal(sbx.answer(st, { mode: "ok" }, "rename_course", { course: c, name: "New name" }, "sandbox-fake-admin-key").body.status, "success");
		assert.equal(ok(st, "get_courses").body.courseRows.find((r: any) => r.code === c).name, "New name");
		assert.equal(ok(st, "update_course_policy", { course: c, alias: "X" }).body.policy.alias, "X");
	});
});

describe("Batch B classes (C12, C13)", () => {
	it("F-B-09: an exam event dates the course's exam, so date-unknown ends", () => {
		const st = mk();
		const code = [...st.tasks.values()].find((t: any) => t.kind === "exam")?.course ?? st.courses[0];
		sbx.scenario(st, `date-unknown:${code}`);
		assert.ok(!("dueAtMs" in sbx.view(st).tasks.find((t: any) => t.kind === "exam" && t.course.toUpperCase() === code.toUpperCase())));
		const start = day(9, 0, 30).getTime();
		ok(st, "create_event", { title: "exam", category: "exam", course: code, startTime: new Date(start).toISOString(), endTime: new Date(start + 4 * 3_600_000).toISOString() });
		const t = sbx.view(st).tasks.find((x: any) => x.kind === "exam" && x.course.toUpperCase() === code.toUpperCase());
		assert.equal(t.dueAtMs, start);
	});
	it("F-B-13: the sweep needles name one sandbox only, never a root-less pattern", () => {
		const a = sbx.sweepNeedles({ dataDir: "C:\r1\lh-sbx-1", port: 3002 });
		const b = sbx.sweepNeedles({ dataDir: "C:\r2\lh-sbx-2", port: 3004 });
		for (const n of [...a, ...b]) { assert.notEqual(n, "sandbox.mjs mock"); assert.ok(!/next-sandbox/.test(n)); }
		assert.ok(a.every((n: string) => !b.includes(n)));
	});
});
