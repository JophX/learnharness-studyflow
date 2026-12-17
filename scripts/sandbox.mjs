#!/usr/bin/env node
/**
 * The test sandbox: a throwaway copy of the study app's data, a mock StudyFlow, and a server of the DEPLOYED build on its
 * own port, so UI tests (Playwright drivers, real-AI chat tests) never touch the real data, real StudyFlow or :3000.
 *
 *   node scripts/sandbox.mjs start [--port 3002] [--with-key]    copy data, start mock + server, print URL / log / PIDs
 *   node scripts/sandbox.mjs stop [--clean] [--clean-build]      kill server + mock (whole trees), sweep; --clean deletes the data copy
 *   node scripts/sandbox.mjs mode <name>[=ms]                    flip the mock live: ok | slow-write[=70000] | slow-read[=ms] | timeout | refuse | forbidden | down | http500
 *   node scripts/sandbox.mjs status                              what runs, mock mode, request counts
 * Env: LH_SANDBOX_ROOT (default <os tmp>/lh-sandbox) holds data-<stamp>/, mock-<stamp>.jsonl, server-<port>.log, state.json, mode.json.
 *
 * Safety (docs/TEST_SANDBOX.md): the copy's studyflow/settings.json execUrl is the mock and start REFUSES otherwise; no adminKey
 * unless --with-key (a fake one the mock accepts); the server runs from a COPY of .next (.next-sandbox) so a build-swap on
 * :3000/:3001 is not disturbed; ports 3000/3001 are never used; every model slot, background role and session role in the copy
 * (and every copied chat's own setting) is Haiku at effort low; per-turn caps via LH_TURN_MAX_MS, LH_RUN_OUTPUT_BUDGET and
 * CLAUDE_CODE_MAX_OUTPUT_TOKENS (the guard in src/agent/call-guard.ts: ledger in <data>/usage/model-calls.jsonl).
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { copyTree, removeTree } from "./lib/tree.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const REAL_DATA = path.join(REPO, "data");
const ROOT = path.resolve(process.env.LH_SANDBOX_ROOT || path.join(os.tmpdir(), "lh-sandbox"));
const STATE = path.join(ROOT, "state.json");
const MODE = path.join(ROOT, "mode.json");
const FAKE_KEY = "sandbox-fake-admin-key";
const DIST = ".next", SBX_DIST = ".next-sandbox";
const PROTECTED_PORTS = new Set([3000, 3001]);
/** Skipped in the copy: voice models (LH_VOICE_DIR points at the real ones), old backups, the usage ledger (fresh), logs, and StudyFlow's pending queues (the sandbox starts with nothing waiting to be sent). */
const SKIP = [/^voice(\/|$)/, /^mind\.bak/, /^usage(\/|$)/, /^logs(\/|$)/, /^debug(\/|$)/, /^studyflow\/(outbox|outbox-done|sync-queue)\.json$/, /^studyflow\/sent\.jsonl$/, /\.bak(-[^/]*)?$/];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };

// ───────────────────────────── the mock StudyFlow ─────────────────────────────

const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const wholeDays = (a, b) => Math.round((dayStart(b).getTime() - dayStart(a).getTime()) / 86_400_000);
const TYPE_OF = { study: "study_block", lecture: "lecture", exam: "exam", deadline: "assignment" };

/** Mock state seeded from the real read shapes in <data>/studyflow/last-today.json and last-range.json, moved by whole days so "today" is today. */
export function createMockState({ dataDir, repo = REPO, now = Date.now() }) {
	const today = readJson(path.join(dataDir, "studyflow", "last-today.json"), { blocks: [], work: [], courses: [] });
	const range = readJson(path.join(dataDir, "studyflow", "last-range.json"), []);
	const shift = wholeDays(Date.parse(today.fetchedAt ?? today.day ?? now) || now, now) * 86_400_000;
	const mv = (b) => ({ ...b, startMs: b.startMs + shift, endMs: b.endMs + shift });
	const blocks = new Map();
	for (const b of [...(Array.isArray(range) ? range : []), ...(today.blocks ?? []), ...(today.exams ?? [])]) blocks.set(b.id, mv(b));
	const tasks = new Map((today.work ?? []).map((w) => [w.taskId, { ...w, ...(w.dueAtMs ? { dueAtMs: w.dueAtMs + shift } : {}), completed: false }]));
	const catalog = readJson(path.join(repo, "src", "server", "studyflow-catalog.json"), { actions: [] }).actions;
	const passports = {};
	const pdir = path.join(repo, "tests", "fixtures", "passports");
	if (fs.existsSync(pdir)) for (const f of fs.readdirSync(pdir)) if (f.endsWith(".json")) { const j = readJson(path.join(pdir, f)); if (j?.id) passports[String(j.id).toUpperCase()] = j; }
	return {
		blocks, tasks, catalog, kindOf: new Map(catalog.map((a) => [a.name, a.kind])), courses: today.courses ?? [], passports, epoch: 1, seq: 0, minutes: [], studyNow: null, now,
		names: {}, renames: [], policies: {}, applied: new Map(),
		scen: { lost: [], dateUnknown: [], failed: [], allPast: [], nowBlocks: [] },
	};
}

const blockOut = (b, now = Date.now()) => ({
	id: b.id, title: b.title, course: b.course, startMs: b.startMs, endMs: b.endMs, durationMin: b.durationMin ?? Math.round((b.endMs - b.startMs) / 60000),
	...(b.taskId ? { taskId: b.taskId } : {}), status: b.status ?? "created", ...(b.reflection ? { reflection: b.reflection } : {}),
	type: b.type ?? TYPE_OF[b.kind] ?? "study_block", ...(b.kind === "deadline" ? { sfKind: "deadline" } : {}), ...(b.isAllDay ? { isAllDay: true } : {}), isPast: b.endMs < now, isActive: b.startMs <= now && now < b.endMs,
});

// ── scenarios (E5): read-only views over the base state, so `scenario reset` restores everything ──
const up = (c) => String(c ?? "").toUpperCase();
const isLost = (st, c) => st.scen.lost.includes(up(c));
const walk = (n, f) => { f(n); for (const c of n?.children ?? []) walk(c, f); };
const findNode = (root, id) => { let hit = null; walk(root, (n) => { if (!hit && n.id === id) hit = n; }); return hit; };
const DAY_MS = 86_400_000;

/** The state as the reads see it: lost courses removed, exam dates unknown or past. */
export function view(st, now = Date.now()) {
	const blocks = [...st.blocks.values()].filter((b) => !isLost(st, b.course));
	const tasks = [...st.tasks.values()].filter((t) => !isLost(st, t.course)).map((t) => {
		if (t.kind !== "exam") return t;
		const c = up(t.course);
		if (st.scen.dateUnknown.includes(c)) { const { dueAtMs, daysLeft, ...rest } = t; return rest; }
		if (st.scen.allPast.includes(c)) return { ...t, dueAtMs: now - 7 * DAY_MS, daysLeft: -7 };
		return t;
	});
	return { blocks, tasks, courses: st.courses.filter((c) => !isLost(st, c)) };
}

/** A course's passport with the active scenarios applied (a copy; the base passport is untouched). */
export function passportView(st, code, now = Date.now()) {
	const root = st.passports[up(code)];
	if (!root) return null;
	const c = up(code), sc = st.scen;
	const unknown = sc.dateUnknown.includes(c), past = sc.allPast.includes(c), failed = sc.failed.includes(c);
	if (!unknown && !past && !failed) return root;
	const p = structuredClone(root);
	walk(p, (n) => {
		if (!/exam/i.test(String(n.kind ?? ""))) return;
		if (unknown) { for (const a of n.attempts ?? []) { a.date = null; a.dateEnd = null; } n.laterSittings = []; }
		if (past) {
			(n.attempts ?? []).forEach((a, i) => { a.date = now - (14 - i) * DAY_MS; a.dateEnd = a.date + 7_200_000; a.state = "in_progress"; a.checkpoints = { ...(a.checkpoints ?? {}), sat: a.checkpoints?.sat ?? a.date, result: null }; });
			for (const l of n.laterSittings ?? []) { l.dateMs = now - 7 * DAY_MS; l.endMs = l.dateMs + 7_200_000; }
		}
		if (failed) {
			if (!Array.isArray(n.attempts) || !n.attempts.length) n.attempts = [{ n: 1, date: now - 3 * DAY_MS, state: "in_progress", checkpoints: {} }];
			const a = n.attempts[n.attempts.length - 1];
			if (Number(a.date) > now) a.date = now - 3 * DAY_MS;
			a.state = "failed"; a.checkpoints = { ...(a.checkpoints ?? {}), sat: a.checkpoints?.sat ?? a.date, result: now - DAY_MS };
		}
	});
	return p;
}

export function cockpit(st, q = {}) {
	const from = Number(q.startDateMs) || 0, to = Number(q.endDateMs) || Infinity;
	const now = Date.now();
	const v = view(st, now);
	const all = v.blocks.filter((b) => b.startMs < to && b.endMs > from).sort((a, b) => a.startMs - b.startMs);
	const tasks = v.tasks;
	return {
		status: "success", dataEpoch: st.epoch, dayStream: all.map((b) => blockOut(b, now)),
		flightPlan: tasks.map((w) => ({ taskId: w.taskId, course: w.course, title: w.title, remainingHours: w.remainingHours, daysLeft: w.daysLeft, kind: w.kind, status: w.status, isCompleted: w.completed })),
		openTasks: tasks.filter((w) => !w.completed).map((w) => ({ id: w.taskId, dueAtMs: w.dueAtMs, passport: w.passport })),
		containers: v.courses.map((c) => ({ courseCode: c, displayName: st.names[c] ?? c })),
	};
}

/** StudyFlow's raw calendar between two instants (E9): `inspect_calendar_events {from, to}` as the bridge's readWindow reads it. */
export function calendarEvents(st, q = {}, now = Date.now()) {
	const from = iso(q.from) ?? -Infinity, to = iso(q.to) ?? Infinity;
	const v = view(st, now);
	const events = v.blocks.filter((b) => b.startMs < to && b.endMs > from).map((b) => ({ id: b.id, title: b.title, start: new Date(b.startMs).toISOString(), end: new Date(b.endMs).toISOString(), isAllDay: Boolean(b.isAllDay), type: b.type ?? TYPE_OF[b.kind] ?? "study_block", course: b.course, description: String(b.description ?? "").slice(0, 100) }));
	// exams are calendar entries too (the task's sitting, 3 h)
	for (const t of v.tasks) if (t.kind === "exam" && !t.completed && t.dueAtMs && t.dueAtMs < to && t.dueAtMs + 10_800_000 > from) events.push({ id: `exam_${t.taskId}`, title: String(t.title), start: new Date(t.dueAtMs).toISOString(), end: new Date(t.dueAtMs + 10_800_000).toISOString(), isAllDay: false, type: "exam", course: t.course });
	events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
	return { status: "success", dataEpoch: st.epoch, events };
}

const iso = (v) => { const t = Date.parse(String(v)); return Number.isFinite(t) ? t : null; };

// ── StudyFlow's replan (E3) ──
const typeOf = (b) => b.type ?? TYPE_OF[b.kind] ?? "study_block";
const isStudy = (b) => typeOf(b) === "study_block";
const fixedBlock = (b) => !b.isAllDay && (!isStudy(b) || b.locked);
const at = (dayMs, h, m) => { const d = new Date(dayMs); d.setHours(h, m, 0, 0); return d.getTime(); };
const STEP = 300_000;

/**
 * Unlocked study blocks that collide with a fixed item move to the next free slot that day between 07:20 and 23:20, else the
 * next day (up to a week). They get new ids and keep their titles. Fixed events, exams, locked blocks, done and past blocks stay.
 * Returns the moves as [{from, to}].
 */
export function replan(st, now = Date.now()) {
	const moves = [];
	const live = () => [...st.blocks.values()].filter((b) => !b.isAllDay);
	const collides = (b) => live().some((f) => f !== b && fixedBlock(f) && f.startMs < b.endMs && f.endMs > b.startMs);
	const movable = live().filter((b) => isStudy(b) && !b.locked && b.status !== "done" && b.endMs > now).sort((a, b) => a.startMs - b.startMs);
	for (const b of movable) {
		if (!collides(b)) continue;
		const dur = b.endMs - b.startMs;
		let spot = null;
		for (let d = 0; d < 7 && spot === null; d++) {
			const day = new Date(dayStart(b.startMs)); day.setDate(day.getDate() + d);
			const lo = at(day.getTime(), 7, 20), hi = at(day.getTime(), 23, 20);
			let s0 = d === 0 ? Math.max(b.startMs, lo, Math.ceil(now / STEP) * STEP) : lo;
			s0 = Math.ceil(s0 / STEP) * STEP;
			for (let s = s0; s + dur <= hi; s += STEP) {
				if (!live().some((f) => f !== b && f.startMs < s + dur && f.endMs > s)) { spot = s; break; }
			}
		}
		if (spot === null) continue;
		st.blocks.delete(b.id);
		const moved = { ...b, id: `blk_replan_${++st.seq}@sandbox`, startMs: spot, endMs: spot + dur };
		st.blocks.set(moved.id, moved);
		moves.push({ from: b, to: moved });
	}
	return moves;
}

const CATEGORY_TYPE = { exam: "exam", lecture: "lecture", exercise: "lecture", lab: "lecture", assignment: "assignment", deadline: "assignment" };

// ── course and passport writes (E6) ──
function recordStep(st, p) {
	const root = st.passports[up(p.courseId)];
	if (!root) return { _error: `No passport for ${p.courseId}.` };
	const node = findNode(root, String(p.nodeId));
	if (!node) return { _error: `No part ${p.nodeId} in ${p.courseId}.` };
	if (!Array.isArray(node.attempts)) node.attempts = [];
	const n = Number(p.attempt) || (node.attempts.length || 1);
	let a = node.attempts.find((x) => Number(x.n) === n) ?? node.attempts[n - 1];
	if (!a) { a = { n, date: null, state: "in_progress", checkpoints: {} }; node.attempts.push(a); }
	a.checkpoints = { ...(a.checkpoints ?? {}) };
	const step = String(p.step), t = Number(p.at) || Date.now();
	if (p.clear === true || p.clear === "true") { delete a.checkpoints[step]; if (["passed", "failed", "komplettering"].includes(step)) { a.checkpoints.result = null; a.state = "in_progress"; } }
	else if (["passed", "failed", "komplettering"].includes(step)) { a.state = step; a.checkpoints.result = t; if (step === "passed") node.state = "done"; }
	else if (["missed", "deferred", "skipped"].includes(step)) a.state = step;
	else if (["done", "submitted", "handed_in"].includes(step)) { a.state = "submitted"; a.checkpoints.submitted = t; }
	else a.checkpoints[step] = t;
	return { message: `Recorded ${step} on ${node.name ?? node.id} (attempt ${n}).` };
}
function applyPatch(st, p) {
	let patch = p.patch;
	if (typeof patch === "string") { try { patch = JSON.parse(patch); } catch { return { _error: "The patch is not valid JSON." }; } }
	const root = st.passports[up(p.courseId)];
	if (!root) return { _error: `No passport for ${p.courseId}.` };
	const ops = Array.isArray(patch) ? patch : Array.isArray(patch?.ops) ? patch.ops : patch ? [patch] : [];
	let n = 0;
	for (const op of ops) { const node = op?.nodeId ? findNode(root, String(op.nodeId)) : null; if (node && op.fields && typeof op.fields === "object") { Object.assign(node, op.fields); n++; } }
	return { message: `Passport patch applied (${n} change${n === 1 ? "" : "s"}).` };
}
function editNode(st, p) {
	let fields = p.fields;
	if (typeof fields === "string") { try { fields = JSON.parse(fields); } catch { return { _error: "The fields are not valid JSON." }; } }
	for (const root of Object.values(st.passports)) { const node = findNode(root, String(p.nodeId)); if (node) { Object.assign(node, fields ?? {}); return { message: `Part ${p.nodeId} changed.` }; } }
	return { _error: `No part ${p.nodeId}.` };
}
/** An exam event dates the course's exam, as StudyFlow does: the scenario "date unknown" ends, the exam task and the passport's open exam attempt take the date. */
function dateExam(st, course, startMs, endMs) {
	const c = up(course);
	st.scen.dateUnknown = st.scen.dateUnknown.filter((x) => x !== c);
	for (const t of st.tasks.values()) if (t.kind === "exam" && up(t.course) === c) { t.dueAtMs = startMs; t.daysLeft = Math.ceil((startMs - Date.now()) / DAY_MS); }
	const root = st.passports?.[c];
	if (root) walk(root, (n) => {
		if (!/exam/i.test(String(n.kind ?? ""))) return;
		for (const a of n.attempts ?? []) if (!a.state || a.state === "open" || a.state === "in_progress" || a.date == null) { a.date = startMs; a.dateEnd = endMs; }
	});
}

const courseOf = (p) => String(p.course ?? p.courseCode ?? p.courseId ?? "");

/** Apply one write to the state; returns the reply body (without status/epoch). */
export function applyWrite(st, action, p) {
	const id = p.blockId ?? p.eventId ?? p.sessionId ?? p.id;
	switch (action) {
		case "create_event": {
			const startMs = iso(p.startTime) ?? (Number(p.startMs) || Date.now()), endMs = iso(p.endTime) ?? (Number(p.endMs) || startMs + 3_600_000);
			const type = CATEGORY_TYPE[String(p.category ?? "").toLowerCase()] === "assignment" ? "personal" : CATEGORY_TYPE[String(p.category ?? "").toLowerCase()] ?? "personal";
			const ev = { id: `evt_mock_${++st.seq}@sandbox`, title: String(p.title ?? "Event"), course: String(p.course ?? p.courseId ?? (type === "personal" ? "Personal" : "General")), startMs, endMs, durationMin: Math.round((endMs - startMs) / 60000), status: "created", type, isAllDay: false, locked: true, sfCreated: true };
			st.blocks.set(ev.id, ev);
			if (type === "exam") dateExam(st, ev.course, startMs, endMs);
			replan(st);
			return { eventId: ev.id, event: blockOut(ev), message: `Created "${ev.title}".` };
		}
		case "add_task": {
			const t = { taskId: `TASK_mock_${++st.seq}`, course: String(p.course ?? "General"), title: String(p.title ?? "Task"), remainingHours: Number(p.hours ?? p.est ?? p.durationHours) || 1, daysLeft: 7, kind: String(p.kind ?? p.category ?? "assignment"), status: "on_track", completed: false, ...(iso(p.due) ? { dueAtMs: iso(p.due) } : {}) };
			st.tasks.set(t.taskId, t);
			replan(st);
			return { taskId: t.taskId, message: `Added "${t.title}".` };
		}
		case "update_task": {
			const t = st.tasks.get(String(p.taskId ?? id));
			if (!t) return { _error: `Unknown task ${p.taskId ?? id}.` };
			if (p.completed !== undefined) t.completed = p.completed === true || p.completed === "true";
			if (p.title) t.title = String(p.title);
			return { taskId: t.taskId, message: "Task updated." };
		}
		case "reflect_session": {
			const b = st.blocks.get(String(id));
			if (b) { b.reflection = String(p.reflection ?? ""); if (p.reflection === "done") b.status = "done"; if (p.reflection === "undone") b.status = "created"; }
			return { message: `Reflection ${p.reflection ?? ""} recorded.` };
		}
		case "edit_block": {
			const b = st.blocks.get(String(id));
			if (!b) return { _error: `No block ${id}.` };
			// StudyFlow's handleEditBlock: title and/or notes only (moves are move_block); the reply is the before/after image.
			if (p.title === undefined && p.description === undefined) return { _error: "A title or a description is required." };
			const before = { title: b.title, description: b.description ?? "" };
			if (p.title !== undefined) b.title = String(p.title);
			if (p.description !== undefined) b.description = String(p.description);
			return { eventId: b.id, before, after: { title: b.title, description: b.description ?? "" } };
		}
		case "delete_event": {
			// StudyFlow deletes only events it created itself (the sf_created tag), and is owner-gated (checked in answer()).
			const b = st.blocks.get(String(id));
			if (!b) return { eventId: id, deleted: false, message: "It is already gone from the calendar." };
			if (!b.sfCreated) return { _error: `"${b.title}" was not created by StudyFlow, so it is not deleted.` };
			st.blocks.delete(b.id);
			return { eventId: b.id, deleted: true, message: `Removed "${b.title}".` };
		}
		case "delete_task": {
			const t = st.tasks.get(String(p.taskId ?? id));
			if (!t) return { _error: `No item with id ${p.taskId ?? id} was found — nothing to delete.` };
			if (p.confirm !== true && p.confirm !== "true") return { status: "preview", deleted: false, requiresConfirmation: true, message: `This would delete "${t.title}". Send confirm: true to go ahead.` };
			st.tasks.delete(t.taskId);
			replan(st);
			return { taskId: t.taskId, deleted: true, message: `Deleted "${t.title}".` };
		}
		case "log_focus_session": {
			const m = Number(p.minutes ?? p.durationMin) || 0;
			st.minutes.push({ at: Date.now(), minutes: m, course: p.course ?? null });
			return { message: `Logged ${m} min.` };
		}
		case "study_now_set":
			st.studyNow = { source: p.source === "harness" ? "harness" : "studyflow", label: p.label, course: p.course ?? null, taskId: p.taskId ?? null, blockId: p.blockId ?? null, startedMs: Number(p.startedMs) || Date.now() };
			return { now: st.studyNow };
		case "study_now_clear":
			if (!st.studyNow || st.studyNow.source === p.source) st.studyNow = null;
			return {};
		case "passport_record_step": return recordStep(st, p);
		case "passport_apply_patch": return applyPatch(st, p);
		case "passport_edit_node": return editNode(st, p);
		case "update_course_policy": {
			const c = courseOf(p);
			if (!c) return { _error: "update_course_policy needs a course." };
			const cur = { ...(st.policies[up(c)] ?? {}) };
			for (const k of ["alias", "color", "hasPreread", "hasReview", "lectureMode", "notes", "priority", "timeEditUrl"]) if (p[k] !== undefined) cur[k] = p[k];
			for (const k of String(p.unset ?? "").split(",").map((x) => x.trim()).filter(Boolean)) delete cur[k];
			st.policies[up(c)] = cur;
			return { course: c, policy: cur, message: `Updated ${c}'s settings.` };
		}
		case "register_course": {
			const c = String(p.code ?? p.courseCode ?? "");
			if (!c) return { _error: "register_course needs a code." };
			if (!st.courses.some((x) => up(x) === up(c))) st.courses.push(c);
			if (p.name || p.alias) st.names[c] = String(p.name ?? p.alias);
			return { course: c, message: `Registered ${c}.` };
		}
		case "rename_course": {
			const c = courseOf(p), to = String(p.name ?? "");
			if (!c || !to) return { _error: "rename_course needs a course and a name." };
			const code = st.courses.find((x) => up(x) === up(c)) ?? c;
			const from = st.names[code] ?? code;
			st.names[code] = to;
			st.renames.push({ courseCode: code, from, to, atMs: Date.now() });
			return { from, to, message: `Renamed ${code} to "${to}".` };
		}
		default:
			return { message: `Mock: ${action} done.` };
	}
}

// ── StudyFlow-side changes (E7), as if the learner used StudyFlow; each bumps the epoch ──
function parseHm(t) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? "")); if (!m) throw new Error(`"${t}" is not HH:MM`); return [Number(m[1]), Number(m[2])]; }
export function sfChange(st, sub, args) {
	const now = Date.now();
	const done = (message, extra = {}) => { st.epoch++; return { ok: true, message, epoch: st.epoch, ...extra }; };
	const block = (id) => { const b = st.blocks.get(String(id)); if (!b) throw new Error(`No block ${id}.`); return b; };
	switch (sub) {
		case "tick": { const b = block(args[0]); b.status = "done"; b.reflection = "done"; return done(`${b.title} ticked.`); }
		case "untick": { const b = block(args[0]); b.status = "created"; b.reflection = "undone"; return done(`${b.title} unticked.`); }
		case "move": {
			const b = block(args[0]); const [h, m] = parseHm(args[1]);
			const dur = b.endMs - b.startMs, start = at(b.startMs, h, m);
			st.blocks.delete(b.id);
			const nb = { ...b, id: `blk_sf_${++st.seq}@sandbox`, startMs: start, endMs: start + dur, locked: true };
			st.blocks.set(nb.id, nb);
			const moves = replan(st, now);
			return done(`${b.title} moved to ${args[1]} (new id ${nb.id}).`, { id: nb.id, replanned: moves.length });
		}
		case "add-task": {
			const [course, title, due] = args;
			if (!course || !title) throw new Error('usage: sf add-task <course> "<title>" <dueISO>');
			const t = { taskId: `TASK_sf_${++st.seq}`, course, title, remainingHours: 2, daysLeft: 7, kind: "assignment", status: "on_track", completed: false, ...(iso(due) ? { dueAtMs: iso(due) } : {}) };
			st.tasks.set(t.taskId, t);
			replan(st, now);
			return done(`Task "${title}" added to ${course}.`, { taskId: t.taskId });
		}
		case "add-event": {
			const [title, span, kind] = args;
			const m = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/.exec(String(span ?? ""));
			if (!title || !m) throw new Error('usage: sf add-event "<title>" <HH:MM>-<HH:MM> [personal]');
			const day = dayStart(now).getTime(), [h1, m1] = parseHm(m[1]), [h2, m2] = parseHm(m[2]);
			const ev = { id: `evt_sf_${++st.seq}@sandbox`, title, course: kind === "personal" ? "Personal" : "General", startMs: at(day, h1, m1), endMs: at(day, h2, m2), status: "created", type: kind === "personal" ? "personal" : "lecture", isAllDay: false, locked: true };
			ev.durationMin = Math.round((ev.endMs - ev.startMs) / 60000);
			st.blocks.set(ev.id, ev);
			const moves = replan(st, now);
			return done(`Event "${title}" added.`, { id: ev.id, replanned: moves.length });
		}
		case "rename": {
			const [code, to] = args;
			if (!code || !to) throw new Error("usage: sf rename <code> <new>");
			const c = st.courses.find((x) => up(x) === up(code)) ?? code, from = st.names[c] ?? c;
			st.names[c] = to; st.renames.push({ courseCode: c, from, to, atMs: now });
			return done(`${c} renamed ${from} -> ${to}.`);
		}
		case "study-now": {
			if (args[0] === "clear") { st.studyNow = null; return done("study-now cleared."); }
			const t = st.tasks.get(String(args[0]));
			if (!t) throw new Error(`No task ${args[0]}.`);
			st.studyNow = { source: "studyflow", label: t.title, course: t.course, taskId: t.taskId, blockId: null, startedMs: now };
			return done(`Studying ${t.title} in StudyFlow.`);
		}
		default: throw new Error("sf: tick <blockId> | untick <blockId> | move <blockId> <HH:MM> | add-task <course> \"<title>\" <dueISO> | add-event \"<title>\" <HH:MM>-<HH:MM> [personal] | rename <code> <new> | study-now <taskId>|clear");
	}
}

// ── last calendar week (E4) ──
const SEED_TITLE = { CG: "CG: Shaders", MB: "MB: ROS 2 lab", AI: "AI: MA3 Learning", PRESTANDA: "PRESTANDA: Hash tables", MATRIS: "MATRIS: Eigenvalues" };
const SEED_WEEK = [
	[["CG", 9, "done"], ["MB", 13, "done"]], [["AI", 9, "done"], ["PRESTANDA", 13, "done"]], [["MATRIS", 9, "done"], ["CG", 13, "undone"]],
	[["MB", 9, "undone"], ["AI", 13, "undone"]], [["PRESTANDA", 9, "undone"], ["MATRIS", 13, "undone"]],
];
/** Writes last calendar week (Mon-Sun before the current week) into the state; returns what seed-week.json holds. */
export function seedWeek(st, now = Date.now()) {
	for (const id of [...st.blocks.keys()]) if (id.startsWith("seedw_")) st.blocks.delete(id);
	const t = dayStart(now); t.setDate(t.getDate() - ((t.getDay() + 6) % 7) - 7);
	const out = { blocks: [], missed: [], done: [] };
	let n = 0;
	const put = (b) => { st.blocks.set(b.id, b); };
	SEED_WEEK.forEach((day, i) => {
		const d = addDays(t, i).getTime();
		for (const [course, h, status] of day) {
			const b = { id: `seedw_${++n}@sandbox`, title: `Deep Work · ${SEED_TITLE[course]}`, course, startMs: at(d, h, 0), endMs: at(d, h + 2, 0), durationMin: 120, status: status === "done" ? "done" : "created", ...(status === "done" ? { reflection: "done" } : {}), type: "study_block" };
			put(b);
			out.blocks.push({ id: b.id, course, title: b.title, startMs: b.startMs, endMs: b.endMs, status });
			(status === "done" ? out.done : out.missed).push(b.id);
		}
	});
	for (const [title, di, h1, h2] of [["Football", 2, 18, 20], ["Family lunch", 5, 12, 14]]) {
		const d = addDays(t, di).getTime();
		put({ id: `seedw_${++n}@sandbox`, title, course: "Personal", startMs: at(d, h1, 0), endMs: at(d, h2, 0), durationMin: (h2 - h1) * 60, status: "created", type: "personal", isAllDay: false, locked: true });
	}
	st.epoch++;
	return out;
}

// ── scenarios (E5) ──
export function scenario(st, spec, now = Date.now()) {
	const sc = st.scen;
	const [name, ...rest] = String(spec ?? "").split(":");
	const arg = rest.join(":");
	const push = (list, v) => { if (!v) throw new Error(`scenario ${name} needs a value (${name}:<value>)`); if (!list.includes(up(v))) list.push(up(v)); };
	if (name === "reset") {
		for (const nb of sc.nowBlocks) { const b = st.blocks.get(nb.id); if (b) { b.startMs = nb.startMs; b.endMs = nb.endMs; b.durationMin = nb.durationMin; } }
		st.scen = { lost: [], dateUnknown: [], failed: [], allPast: [], nowBlocks: [] };
	}
	else if (name === "lost") push(sc.lost, arg);
	else if (name === "date-unknown") push(sc.dateUnknown, arg);
	else if (name === "failed") push(sc.failed, arg);
	else if (name === "all-past") push(sc.allPast, arg);
	else if (name === "now-block") {
		const b = st.blocks.get(arg);
		if (!b) throw new Error(`No block ${arg}.`);
		if (!sc.nowBlocks.some((x) => x.id === b.id)) sc.nowBlocks.push({ id: b.id, startMs: b.startMs, endMs: b.endMs, durationMin: b.durationMin });
		b.startMs = now - 30 * 60_000; b.endMs = now + 60 * 60_000; b.durationMin = 90;
	}
	else if (name) throw new Error("scenario: lost:<course> | date-unknown:<course> | failed:<course> | all-past:<course> | now-block:<blockId> | reset");
	st.epoch++;
	const s = st.scen;
	return { ok: true, epoch: st.epoch, active: { lost: s.lost, dateUnknown: s.dateUnknown, failed: s.failed, allPast: s.allPast, nowBlocks: s.nowBlocks.map((x) => x.id) } };
}

function readReply(st, action, q) {
	switch (action) {
		case "get_cockpit_state": case "cockpit_state": return cockpit(st, q);
		case "inspect_calendar_events": return calendarEvents(st, q);
		case "get_courses": { const cs = view(st).courses; return { status: "success", courses: [...cs, "General"], courseRows: cs.map((c) => ({ code: c, name: st.names[c] ?? c })) }; }
		case "data_epoch": return { status: "success", ok: true, dataEpoch: st.epoch };
		case "describe_actions": return { status: "success", actions: st.catalog };
		case "study_now_get": return { status: "success", dataEpoch: st.epoch, now: st.studyNow };
		case "course_renames_get": return { status: "success", renames: st.renames };
		case "get_progress": {
			const day = dayStart(Date.now()).getTime(), byCourse = {};
			for (const m of st.minutes) byCourse[m.course ?? "General"] = (byCourse[m.course ?? "General"] ?? 0) + m.minutes;
			return { status: "success", days: Object.keys(byCourse).length ? [{ dayMs: day, byCourse }] : [] };
		}
		case "get_passports": {
			const want = String(q.courseId ?? q.course ?? "").toUpperCase();
			const list = Object.keys(st.passports).filter((k) => (!want || k === want) && !isLost(st, k)).map((k) => ({ passport: passportView(st, k) }));
			return { status: "success", passports: list };
		}
		default: return { status: "success" };
	}
}

// ── modes (E2): <mode>[=ms][-once][:action[,action]][@param=value] ──
const MODES = ["ok", "slow-write", "slow-read", "timeout", "refuse", "forbidden", "down", "http500"];
/** One `mode` argument -> a global mode ({mode, ms}) or a scoped / one-shot rule. */
export function parseMode(spec) {
	let rest = String(spec ?? "").trim(), param = null, actions = [], ms = 0, once = false;
	const atIx = rest.indexOf("@");
	if (atIx >= 0) { const kv = rest.slice(atIx + 1), eq = kv.indexOf("="); if (eq < 1) throw new Error(`mode: "@${kv}" must be @param=value`); param = { k: kv.slice(0, eq), v: kv.slice(eq + 1) }; rest = rest.slice(0, atIx); }
	const colon = rest.indexOf(":");
	if (colon >= 0) { actions = rest.slice(colon + 1).split(",").map((x) => x.trim()).filter(Boolean); rest = rest.slice(0, colon); }
	if (/-once/.test(rest)) { once = true; rest = rest.replace("-once", ""); }
	const eq = rest.indexOf("=");
	if (eq >= 0) { ms = Number(rest.slice(eq + 1)); rest = rest.slice(0, eq); if (!(ms >= 0)) throw new Error("mode: the time after = must be milliseconds"); }
	if (!MODES.includes(rest)) throw new Error(`mode: ${MODES.join(" | ")} (slow-* take =ms; add -once, :action[,action], @param=value)`);
	const scoped = once || actions.length || param;
	return { mode: rest, ...(ms ? { ms } : {}), ...(scoped ? { rule: { mode: rest, ...(ms ? { ms } : {}), ...(once ? { once: true } : {}), ...(actions.length ? { actions } : {}), ...(param ? { param } : {}) } } : {}) };
}
/** The mode file after one `mode` argument. `ok` clears everything; a global mode keeps the scoped rules; a rule is added. */
export function applyModeSpec(cfg, spec) {
	const p = parseMode(spec);
	const base = { mode: cfg?.mode ?? "ok", ...(cfg?.ms ? { ms: cfg.ms } : {}), rules: [...(cfg?.rules ?? [])] };
	if (p.rule) return { ...base, rules: [...base.rules, { id: `r${Date.now()}${base.rules.length}`, ...p.rule }] };
	if (p.mode === "ok") return { mode: "ok", rules: [] };
	return { mode: p.mode, ...(p.ms ? { ms: p.ms } : {}), rules: base.rules };
}
/** The mode that applies to this request: the first matching rule, else the global mode. A matched one-shot rule is handed to `consume`. */
export function pickMode(cfg, action, params, isWrite, consume = () => {}) {
	for (const r of cfg?.rules ?? []) {
		if (r.actions && !r.actions.includes(action)) continue;
		if (r.param && String(params?.[r.param.k]) !== r.param.v) continue;
		if (r.mode === "slow-write" && !isWrite) continue;
		if (r.mode === "slow-read" && isWrite) continue;
		if (r.once) consume(r.id);
		return r;
	}
	return { mode: cfg?.mode ?? "ok", ms: cfg?.ms };
}
const describeMode = (r) => `${r.mode}${r.ms ? `=${r.ms}` : ""}${r.once ? " once" : ""}${r.actions ? ` on ${r.actions.join(",")}` : ""}${r.param ? ` where ${r.param.k}=${r.param.v}` : ""}`;

// ── duplicates (E8) ──
const DUP_WINDOW_MS = 10 * 60_000;
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const withoutRid = (p) => { const { requestId, ...rest } = p; return rest; };

/** One request through the mock. mode = { mode, ms }. Returns { delay, destroy, hang, code, body, write, dup }. */
export function answer(st, mode, action, params, key) {
	const kind = action === "describe_actions" ? "read" : st.kindOf.get(action);
	if (!kind) return { code: 200, body: { status: "error", message: `Unknown action: ${action}` }, write: false };
	const write = kind !== "read";
	const m = mode?.mode ?? "ok", ms = Number(mode?.ms) || 0;
	if (m === "down") return { destroy: true, write };
	if (m === "timeout") return { hang: true, write };
	if (m === "http500") return { code: 500, body: { status: "error", message: "Mock: StudyFlow is failing (http500 mode)." }, write };
	const delay = (m === "slow-write" && write ? ms || 70_000 : 0) + (m === "slow-read" && !write ? ms || 20_000 : 0);
	if (!write) return { delay, code: 200, body: readReply(st, action, params), write };
	if (m === "refuse") return { delay, code: 200, body: { status: "error", ok: false, message: `Mock refusal: StudyFlow would not do ${action} (refuse mode).` }, write };
	if (m === "forbidden") return { delay, code: 200, body: { status: "forbidden", message: "Mock: StudyFlow wants its owner key for this (forbidden mode)." }, write };
	// StudyFlow's doPost gates its admin list, which holds the deletes too (delete_event, delete_task), behind the owner key.
	if ((kind === "admin" || kind === "destructive") && key !== FAKE_KEY) return { delay, code: 200, body: { status: "forbidden", message: `Mock: ${action} is an owner action and needs StudyFlow's owner key.` }, write };
	const dry = params.dryRun === true || params.dryRun === "true" || params.apply === false || params.apply === "false";
	if (dry && (action.startsWith("passport_") || action === "harness_sync" || action === "rename_course")) return { delay, code: 200, body: { status: "preview", changes: [], message: "PREVIEW, nothing was saved." }, write, noBump: true };

	// E8: the same action and params (requestId aside), or the same requestId, applied in the last 10 min is a duplicate.
	const now = Date.now(), rid = params.requestId ? String(params.requestId) : null, hkey = `${action}|${stable(withoutRid(params))}`;
	for (const [k, v] of st.applied) if (now - v.at >= DUP_WINDOW_MS) st.applied.delete(k);
	const byRid = rid ? st.applied.get(`rid|${rid}`) : undefined, byHash = st.applied.get(hkey);
	const dup = Boolean(byRid || byHash);
	// StudyFlow dedupes by requestId for the actions whose catalog entry lists it: answered again, not applied again.
	if (byRid && st.catalog.find((a) => a.name === action)?.params?.includes("requestId")) return { delay, code: 200, body: byRid.body, write, noBump: true, dup: true };
	const out = applyWrite(st, action, params);
	if (out._error) return { delay, code: 200, body: { status: "error", ok: false, message: out._error }, write, noBump: true };
	const body = { status: "success", ok: true, ...out };
	st.applied.set(hkey, { at: now, body });
	if (rid) st.applied.set(`rid|${rid}`, { at: now, body });
	return { delay, code: 200, body, write, dup };
}

/** The control commands the CLI sends to the running mock (POST /__ctl): state changes a script cannot make through the StudyFlow actions. */
function control(st, req) {
	try {
		if (req.cmd === "sf") return sfChange(st, req.sub, req.args ?? []);
		if (req.cmd === "scenario") return scenario(st, req.spec);
		if (req.cmd === "seed-week") return { ok: true, epoch: st.epoch, seed: seedWeek(st) };
		if (req.cmd === "state") return { ok: true, epoch: st.epoch, scen: st.scen, blocks: st.blocks.size, tasks: st.tasks.size, minutes: st.minutes, renames: st.renames, names: st.names, studyNow: st.studyNow };
		return { ok: false, message: `unknown control command ${req.cmd}` };
	} catch (e) { return { ok: false, message: e instanceof Error ? e.message : String(e) }; }
}

/** Starts the mock on `port`, logging one JSON line per request to `logFile`; the mode is re-read from `modeFile` on every request. */
export function startMock({ port, dataDir, logFile, modeFile, repo = REPO, host = "127.0.0.1" }) {
	const st = createMockState({ dataDir, repo });
	const sockets = new Set();
	const server = http.createServer((req, res) => {
		const u = new URL(req.url ?? "/", "http://x");
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* not JSON */ }
			if (u.pathname === "/__ctl") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(control(st, body ?? {}))); }
			const action = u.searchParams.get("action") ?? body?.action ?? "";
			const params = { ...Object.fromEntries(u.searchParams), ...(body?.params ?? {}) }; delete params.action;
			const t0 = Date.now();
			const cfg = readJson(modeFile, { mode: "ok" });
			const kindNow = action === "describe_actions" ? "read" : st.kindOf.get(action);
			const eff = pickMode(cfg, action, params, Boolean(kindNow) && kindNow !== "read", (id) => writeJson(modeFile, { ...cfg, rules: (cfg.rules ?? []).filter((r) => r.id !== id) }));
			const r = answer(st, eff, action, params, body?.key);
			if (r.write && !r.noBump && !r.destroy && !r.hang && r.code === 200 && r.body?.status === "success") st.epoch++;
			const log = (outcome) => { try { fs.appendFileSync(logFile, JSON.stringify({ at: new Date(t0).toISOString(), method: req.method, action, kind: r.write ? "write" : "read", params, hasKey: Boolean(body?.key), mode: eff.mode, ...(params.requestId ? { requestId: params.requestId } : {}), ...(r.dup ? { dup: true } : {}), outcome, status: r.body?.status ?? null, ms: Date.now() - t0, epoch: st.epoch }) + "\n"); } catch { /* log only */ } };
			if (r.destroy) { log("destroyed"); return req.socket.destroy(); }
			if (r.hang) { log("hung"); return; }
			setTimeout(() => {
				if (res.destroyed || res.writableEnded || req.socket.destroyed) return log("client-gone");
				res.writeHead(r.code, { "Content-Type": "application/json" }); res.end(JSON.stringify(r.body)); log("answered");
			}, r.delay || 0);
			if (r.delay) log("delayed");
		});
	});
	server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
	return new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, () => resolve({ server, st, port: server.address().port, close: () => { for (const s of sockets) s.destroy(); return new Promise((r) => server.close(() => r())); } })); });
}

// ───────────────────────────── process helpers ─────────────────────────────

const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8", windowsHide: true });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const killTree = (pid) => { try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* already gone */ } };
const listenerPids = (port) => { try { return ps(`Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`).split(/\s+/).filter(Boolean).map(Number).filter((n) => n > 0); } catch { return []; } };
/** Processes whose command line mentions any needle (the sandbox's own folder names), excluding this process. */
const sweep = (needles) => {
	const out = ps(`Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne ${process.pid} } | ForEach-Object { "$($_.ProcessId)|$($_.Name)|$($_.CommandLine)" }`);
	return out.split(/\r?\n/).filter((l) => l.includes("|") && needles.some((n) => l.includes(n))).map((l) => { const [pid, name, ...cmd] = l.split("|"); return { pid: Number(pid), name, cmd: cmd.join("|") }; });
};
/** The needles that identify ONE sandbox's processes: its own data folder name, its own server port, its own mock (which carries its data folder). Never a root-less needle such as "sandbox.mjs mock" or the shared build folder: another sandbox's stop would kill this one. */
export const sweepNeedles = (st) => [path.basename(st.dataDir), `-p ${st.port} `, `sandbox.mjs mock ${st.dataDir}`];
const freePort = (port, host = "127.0.0.1") => new Promise((r) => { const s = net.createServer(); s.once("error", () => r(false)); s.listen(port, host, () => s.close(() => r(true))); });
async function pickPort(want) {
	for (let p = want; p < want + 50; p++) if (!PROTECTED_PORTS.has(p) && (await freePort(p)) && !listenerPids(p).length) return p;
	throw new Error(`no free port from ${want}`);
}
const dirSize = (d) => { let n = 0; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); n += e.isDirectory() ? dirSize(p) : fs.statSync(p).size; } return n; };
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

// ───────────────────────────── the sandbox settings ─────────────────────────────

const HAIKU = { model: { provider: "claude-code", id: "haiku" }, thinkingLevel: "low" };
const BACKGROUND_ROLES = ["researcher", "demoBuilder", "visualMaker", "extractor", "auditor"];
const SESSION_ROLES = ["planner", "teacher", "prober", "tutor", "ask", "background", "explorer"];

/** Every model choice in the copy becomes Haiku at effort low: the three slots, every background and session role, and each copied chat's own settings (a chat's model beats the slots). */
export function haikuLow(settings) {
	const s = { ...settings, models: { ...(settings.models ?? {}) }, agent: { ...(settings.agent ?? {}) } };
	for (const slot of ["strong", "cheap", "vision"]) s.models[slot] = { ...HAIKU };
	s.agent.models = Object.fromEntries(BACKGROUND_ROLES.map((r) => [r, { ...HAIKU }]));
	s.agent.sessionRoles = Object.fromEntries(SESSION_ROLES.map((r) => [r, { ...HAIKU }]));
	s.claudeCode = { ...(s.claudeCode ?? {}), enabled: true };
	return s;
}
function haikuChats(dataDir) {
	const dir = path.join(dataDir, "chats");
	let n = 0;
	if (!fs.existsSync(dir)) return n;
	for (const f of fs.readdirSync(dir)) {
		if (!f.endsWith(".json")) continue;
		const file = path.join(dir, f), c = readJson(file);
		if (c?.settings && (c.settings.model || c.settings.thinkingLevel)) { c.settings = { ...c.settings, model: { ...HAIKU.model }, thinkingLevel: "low" }; writeJson(file, c); n++; }
	}
	return n;
}

/** The hard stop before anything starts. */
export function assertSafe({ dataDir, mockPort, withKey }) {
	const sf = readJson(path.join(dataDir, "studyflow", "settings.json"), {});
	let u; try { u = new URL(String(sf.execUrl)); } catch { throw new Error(`REFUSED: ${dataDir}\\studyflow\\settings.json has no valid execUrl.`); }
	if (u.hostname !== "127.0.0.1" || Number(u.port) !== mockPort) throw new Error(`REFUSED: execUrl ${sf.execUrl} is not the mock (127.0.0.1:${mockPort}). Real StudyFlow is never contacted from the sandbox.`);
	if (sf.adminKey && !(withKey && sf.adminKey === FAKE_KEY)) throw new Error("REFUSED: the sandbox settings hold an admin key.");
	const a = path.resolve(dataDir).toLowerCase();
	if (a === REAL_DATA.toLowerCase() || a.startsWith(REAL_DATA.toLowerCase() + path.sep)) throw new Error("REFUSED: the sandbox data dir is the real data dir.");
}

// ───────────────────────────── commands ─────────────────────────────

const flag = (args, name) => args.includes(name);
const opt = (args, name, d) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

function serverEnv(port, dataDir) {
	const env = {
		...process.env, NEXT_DIST_DIR: SBX_DIST, LH_DATA_DIR: dataDir, LH_VOICE_DIR: process.env.LH_VOICE_DIR || path.join(REAL_DATA, "voice"),
		LH_TURN_MAX_MS: "240000", LH_RUN_OUTPUT_BUDGET: "40000", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "8000", LH_NO_AUTO_CURATE: "1", PORT: String(port),
	};
	delete env.CLAUDECODE; delete env.ANTHROPIC_API_KEY;
	return env;
}
function spawnServer(port, dataDir, serverLog) {
	const out = fs.openSync(serverLog, "a");
	const server = spawn(process.execPath, [path.join(REPO, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: REPO, env: serverEnv(port, dataDir), detached: true, windowsHide: true, stdio: ["ignore", out, out] });
	server.unref();
	return server;
}
/** Kills the sandbox server tree and starts it again on the same data (a "server restart" mid-run); the mock keeps its state. */
async function restartServer() {
	const st = readJson(STATE);
	if (!st || !alive(st.serverPid)) throw new Error("no sandbox server is running.");
	killTree(st.serverPid);
	for (let i = 0; i < 50 && !(await freePort(st.port)); i++) await sleep(200);
	const server = spawnServer(st.port, st.dataDir, st.serverLog);
	writeJson(STATE, { ...st, serverPid: server.pid, restartedAt: new Date().toISOString() });
	let up = false;
	for (let i = 0; i < 120 && !up; i++) { try { up = (await fetch(st.url + "/", { signal: AbortSignal.timeout(5000) })).status === 200; } catch { await sleep(1000); } }
	if (!up) throw new Error(`the server did not come back on ${st.url}; see ${st.serverLog}`);
	console.log(`server restarted: pid ${server.pid} on ${st.url} (mock state unchanged)`);
}
async function ctl(req) {
	const st = readJson(STATE);
	if (!st || !alive(st.mockPid)) throw new Error("no sandbox mock is running.");
	const r = await fetch(`http://127.0.0.1:${st.mockPort}/__ctl`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) });
	const j = await r.json();
	if (j.ok === false) throw new Error(j.message);
	return j;
}
async function start(args) {
	const old = readJson(STATE);
	if (old && [old.serverPid, old.mockPid].some((p) => p && alive(p))) throw new Error(`a sandbox is already running (${old.url}); run: node scripts/sandbox.mjs stop`);
	const withKey = flag(args, "--with-key");
	const port = await pickPort(Number(opt(args, "--port", 3002)));
	const mockPort = await pickPort(port + 100);
	const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
	const dataDir = path.join(ROOT, `data-${stamp}`);
	const mockLog = path.join(ROOT, `mock-${stamp}.jsonl`), serverLog = path.join(ROOT, `server-${port}.log`);
	fs.mkdirSync(ROOT, { recursive: true });

	// 1. data
	const rel = (p) => path.relative(REAL_DATA, p).split(path.sep).join("/");
	fs.cpSync(REAL_DATA, dataDir, { recursive: true, filter: (s) => { const r = rel(s); return !r || !SKIP.some((re) => re.test(r)); } });
	const size = dirSize(dataDir);
	// 2. mock + settings
	const execUrl = `http://127.0.0.1:${mockPort}/exec`;
	writeJson(path.join(dataDir, "studyflow", "settings.json"), { execUrl, ...(withKey ? { adminKey: FAKE_KEY } : {}) });
	writeJson(path.join(dataDir, "settings.json"), haikuLow(readJson(path.join(dataDir, "settings.json"), { version: 1 })));
	const chats = haikuChats(dataDir);
	assertSafe({ dataDir, mockPort, withKey });
	writeJson(MODE, { mode: "ok" });
	const mockOut = fs.openSync(path.join(ROOT, `mock-${stamp}.out`), "a");
	const mock = spawn(process.execPath, [import.meta.filename, "mock", dataDir, String(mockPort), mockLog], { detached: true, windowsHide: true, stdio: ["ignore", mockOut, mockOut] });
	mock.unref();
	for (let i = 0; i < 50 && (await freePort(mockPort)); i++) await sleep(200);
	if (await freePort(mockPort)) { killTree(mock.pid); throw new Error("the mock did not start; see " + path.join(ROOT, `mock-${stamp}.out`)); }
	// 3. server from a copy of the deployed build (never the live .next)
	const liveId = fs.readFileSync(path.join(REPO, DIST, "BUILD_ID"), "utf8"), sbxId = path.join(REPO, SBX_DIST, "BUILD_ID");
	if (!fs.existsSync(sbxId) || fs.readFileSync(sbxId, "utf8") !== liveId) { removeTree(path.join(REPO, SBX_DIST)); copyTree(path.join(REPO, DIST), path.join(REPO, SBX_DIST)); }
	const env = serverEnv(port, dataDir);
	const server = spawnServer(port, dataDir, serverLog);
	const state = { stamp, root: ROOT, dataDir, port, url: `http://127.0.0.1:${port}`, mockPort, execUrl, mockLog, serverLog, serverPid: server.pid, mockPid: mock.pid, withKey, startedAt: new Date().toISOString() };
	writeJson(STATE, state);
	let up = false;
	for (let i = 0; i < 120 && !up; i++) { try { up = (await fetch(state.url + "/", { signal: AbortSignal.timeout(5000) })).status === 200; } catch { await sleep(1000); } }
	if (!up) { await stop([]); throw new Error(`the server did not answer on ${state.url}; see ${serverLog}`); }
	console.log(`sandbox up
  URL        ${state.url}   (Today: ${state.url}/today)
  data copy  ${dataDir}   ${mb(size)}   (voice, backups, usage ledger, StudyFlow queues not copied; ${chats} chat(s) set to haiku/low)
  mock       ${execUrl}   log ${mockLog}
  server log ${serverLog}
  PIDs       server ${server.pid}, mock ${mock.pid}
  models     every slot / role / chat: claude-code haiku, effort low; per-turn caps: ${env.LH_TURN_MAX_MS} ms wall, ${env.LH_RUN_OUTPUT_BUDGET} background output tokens, ${env.CLAUDE_CODE_MAX_OUTPUT_TOKENS} CLI max output
  admin key  ${withKey ? "fake key set (--with-key)" : "none"}
  ledger     ${path.join(dataDir, "usage", "model-calls.jsonl")}
  switch the mock:  node scripts/sandbox.mjs mode slow-write=70000 | timeout | refuse | forbidden | down | http500 | ok
  stop:             node scripts/sandbox.mjs stop --clean`);
}

async function stop(args) {
	const st = readJson(STATE);
	if (!st) { console.log("no sandbox state; nothing to stop."); return; }
	for (const pid of [st.serverPid, st.mockPid]) if (pid) killTree(pid);
	for (const p of [st.port, st.mockPort]) for (const pid of listenerPids(p)) killTree(pid);
	await sleep(1500);
	const left = sweep(sweepNeedles(st)).filter((x) => x.pid !== process.pid);
	for (const x of left) killTree(x.pid);
	await sleep(500);
	const still = sweep(sweepNeedles(st).slice(0, 1));
	if (flag(args, "--clean")) removeTree(st.dataDir);
	if (flag(args, "--clean-build")) removeTree(path.join(REPO, SBX_DIST));
	fs.rmSync(STATE, { force: true });
	console.log(`sandbox stopped. swept ${left.length} straggler process(es); left running: ${still.length}${still.length ? " " + JSON.stringify(still) : ""}; data copy ${flag(args, "--clean") ? "deleted" : "kept at " + st.dataDir}; ports ${st.port}/${st.mockPort} listening: ${listenerPids(st.port).length + listenerPids(st.mockPort).length}`);
	if (still.length) process.exitCode = 1;
}

function mode(args) {
	if (!args.length) throw new Error("mode: <ok | slow-write[=ms] | slow-read[=ms] | timeout | refuse | forbidden | down | http500>[-once][:action,action][@param=value] (several arguments add several rules; ok clears all)");
	let cfg = readJson(MODE, { mode: "ok" });
	for (const a of args) cfg = applyModeSpec(cfg, a);
	writeJson(MODE, cfg);
	console.log(`mock mode: ${cfg.mode}${cfg.ms ? ` (${cfg.ms} ms)` : ""}${(cfg.rules ?? []).map((r) => `
  rule ${describeMode(r)}`).join("")}`);
}
function dups() {
	const st = readJson(STATE);
	if (!st || !fs.existsSync(st.mockLog)) return console.log("no mock log.");
	const lines = fs.readFileSync(st.mockLog, "utf8").split(String.fromCharCode(10)).filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.kind === "write" && l.outcome === "answered");
	const seen = new Map(), out = [];
	for (const l of lines) {
		const k = l.action + "|" + stable(withoutRid(l.params ?? {}));
		const prev = seen.get(k);
		if (prev && Date.parse(l.at) - Date.parse(prev) < DUP_WINDOW_MS) out.push({ at: l.at, action: l.action, params: l.params, requestId: l.requestId ?? null, firstAt: prev });
		seen.set(k, l.at);
	}
	console.log(JSON.stringify({ writes: lines.length, duplicates: out.length, items: out }, null, 1));
}
function status() {
	const st = readJson(STATE);
	if (!st) return console.log("no sandbox running.");
	const lines = fs.existsSync(st.mockLog) ? fs.readFileSync(st.mockLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
	console.log(JSON.stringify({ ...st, serverAlive: alive(st.serverPid), mockAlive: alive(st.mockPid), mode: readJson(MODE), requests: lines.length, writes: lines.filter((l) => l.kind === "write").length, duplicates: lines.filter((l) => l.dup).length, outcomes: lines.reduce((o, l) => ((o[l.outcome] = (o[l.outcome] ?? 0) + 1), o), {}) }, null, 1));
}

async function main() {
	const [cmd, ...args] = process.argv.slice(2);
	try {
		if (cmd === "start") await start(args);
		else if (cmd === "stop") await stop(args);
		else if (cmd === "mode") mode(args);
		else if (cmd === "status") status();
		else if (cmd === "dups") dups();
		else if (cmd === "restart-server") await restartServer();
		else if (cmd === "seed-week") { const r = await ctl({ cmd: "seed-week" }); const f = path.join(readJson(STATE).root, "seed-week.json"); writeJson(f, r.seed); console.log(`last week seeded: ${r.seed.blocks.length} study blocks (${r.seed.done.length} done, ${r.seed.missed.length} missed), file ${f}`); }
		else if (cmd === "scenario") { for (const spec of args) console.log(JSON.stringify(await ctl({ cmd: "scenario", spec }))); }
		else if (cmd === "sf") { const [sub, ...rest] = args; console.log(JSON.stringify(await ctl({ cmd: "sf", sub, args: rest }))); }
		else if (cmd === "state") console.log(JSON.stringify(await ctl({ cmd: "state" }), null, 1));
		else if (cmd === "mock") { const [dataDir, port, logFile] = args; const m = await startMock({ port: Number(port), dataDir, logFile, modeFile: MODE }); console.log(`mock StudyFlow on ${m.port}`); }
		else { console.error("usage: node scripts/sandbox.mjs start [--port N] [--with-key] | stop [--clean] [--clean-build] | mode <spec>... | restart-server | seed-week | scenario <spec>... | sf <sub> ... | dups | state | status"); process.exitCode = 2; }
	} catch (e) { console.error("sandbox: " + (e instanceof Error ? e.message : e)); process.exitCode = 1; }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
