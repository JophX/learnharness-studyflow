// A tiny stand-in for StudyFlow's Apps Script /exec endpoint, for tests. No dependencies.
//   node scripts/mock-studyflow.mjs [port]     port 0 (default) picks a free one and prints it
//   import { startMock } from "./mock-studyflow.mjs"
// Answers GET /exec?action=... with the JSON shapes in docs/STUDYFLOW_MERGE.md:
//   get_cockpit_state, get_courses, log_focus_session, passport_record_step.
// Env: MOCK_SF_LOG=<file>  append each received query (as one JSON object per line)
//      MOCK_SF_FAIL=1      writes (log_focus_session, passport_record_step, harness_sync) answer HTTP 500
// POST /exec with a JSON body { action, params } (StudyFlow's doPost) answers harness_sync the way StudyFlow's
// scratch_inspect/harness_sync.js does: a dry run (no apply) answers "preview" and keeps nothing, apply keeps the items,
// minutes and metrics, a syncId already applied changes nothing. Bodies are kept in `posts`; the kept state is `harness`.
//      MOCK_SF_SCENARIO=semester   a whole term instead of one course (see semesterPlan below)
// startMock(port, opts) returns { server, port, url, received, setFail(bool), close() }; opts.log and
// opts.fail override the env, and setFail() flips failing while it runs.
import http from "node:http";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export const TASK_ID = "task_linalg_1";
export const BLOCK_IDS = ["blk_linalg_a", "blk_linalg_b", "blk_exam"];

/** The cockpit reply: two study blocks today for LINALG (the second names no task), one exam in 10 days. */
export function cockpitState(now = new Date()) {
	const day = new Date(now);
	day.setHours(0, 0, 0, 0);
	const at = (hour) => day.getTime() + hour * 3_600_000;
	const exam = new Date(day);
	exam.setDate(exam.getDate() + 10);
	exam.setHours(9, 0, 0, 0);
	return {
		status: "success",
		dayStream: [
			{ id: BLOCK_IDS[0], type: "study_block", title: "\u{1F4D8} Assignment 1", course: "LINALG", startMs: at(9), endMs: at(10.5), durationMin: 90, taskId: TASK_ID, status: "planned", sfKind: "study", isPast: false, isActive: false },
			{ id: BLOCK_IDS[1], type: "study_block", title: "Assignment 1", course: "LINALG", startMs: at(13), endMs: at(14), durationMin: 60, taskId: null, status: "planned", sfKind: "study", isPast: false, isActive: false },
			{ id: BLOCK_IDS[2], type: "exam", title: "Exam LINALG", course: "LINALG", startMs: exam.getTime(), endMs: exam.getTime() + 4 * 3_600_000, durationMin: 240, taskId: null, status: "planned", sfKind: "exam", isPast: false, isActive: false },
		],
		flightPlan: [
			{ taskId: TASK_ID, course: "LINALG", title: "Assignment 1", remainingHours: 6, daysLeft: 4, kind: "assignment", isCompleted: false },
		],
		openTasks: [
			{ id: TASK_ID, course: "LINALG", title: "Assignment 1", passport: { courseId: "LINALG", nodeId: "assignment_1", label: "Assignment 1" } },
		],
	};
}

/**
 * A fake term for the fake semester (tests/fixtures/semester): three courses with today's study blocks,
 * open work with remaining hours and passport steps, and exams in the coming weeks. It is STATEFUL like
 * the real StudyFlow: logged minutes lower a task's remaining hours, and a passport step marked done
 * completes its task, so the next read shows the work moved on.
 */
export const SEMESTER = {
	courses: ["RT1101", "ML2301", "MS1402"],
	tasks: [
		{ id: "task_rt_ov1", course: "RT1101", title: "Övning 1: stabilitet och stegsvar", hours: 5, daysLeft: 6, kind: "exercise", node: "ovning_1" },
		{ id: "task_ml_a1", course: "ML2301", title: "Assignment 1: linear and logistic regression", hours: 9, daysLeft: 9, kind: "assignment", node: "assignment_1" },
		{ id: "task_ms_ex2", course: "MS1402", title: "Exercise set 2", hours: 4, daysLeft: 3, kind: "exercise", node: "exercise_set_2" },
		{ id: "task_ms_read3", course: "MS1402", title: "Read lecture notes 3: estimation", hours: 2, daysLeft: 5, kind: "reading", node: "lecture_3" },
	],
	blocks: [
		{ id: "blk_rt_am", course: "RT1101", title: "📘 Övning 1: stabilitet och stegsvar", from: 9, to: 10.5, taskId: "task_rt_ov1" },
		{ id: "blk_ml_pm", course: "ML2301", title: "Assignment 1: linear and logistic regression", from: 13, to: 15, taskId: "task_ml_a1" },
		{ id: "blk_ms_late", course: "MS1402", title: "Exercise set 2", from: 15.5, to: 16.5, taskId: "task_ms_ex2" },
	],
	exams: [
		{ id: "exam_ms", course: "MS1402", title: "Exam MS1402 Probability and Statistics", inDays: 12, hours: 5 },
		{ id: "exam_rt", course: "RT1101", title: "Tentamen RT1101 Reglerteknik", inDays: 40, hours: 4 },
		{ id: "exam_ml", course: "ML2301", title: "Exam ML2301 Machine Learning", inDays: 43, hours: 4 },
	],
};

/** The semester cockpit, from the live state (remaining hours and completed tasks). */
export function semesterState(state, now = new Date()) {
	const day = new Date(now);
	day.setHours(0, 0, 0, 0);
	const at = (hour) => day.getTime() + hour * 3_600_000;
	const examAt = (d) => { const x = new Date(day); x.setDate(x.getDate() + d); x.setHours(8, 0, 0, 0); return x.getTime(); };
	const open = SEMESTER.tasks.filter((t) => !state.done.has(t.id));
	return {
		status: "success",
		dayStream: [
			...SEMESTER.blocks.map((b) => ({ id: b.id, type: "study_block", title: b.title, course: b.course, startMs: at(b.from), endMs: at(b.to), durationMin: Math.round((b.to - b.from) * 60), taskId: b.taskId, status: state.done.has(b.taskId) ? "done" : "planned", sfKind: "study", isPast: false, isActive: false })),
			...SEMESTER.exams.map((e) => ({ id: e.id, type: "exam", title: e.title, course: e.course, startMs: examAt(e.inDays), endMs: examAt(e.inDays) + e.hours * 3_600_000, durationMin: e.hours * 60, taskId: null, status: "planned", sfKind: "exam", isPast: false, isActive: false })),
		],
		flightPlan: SEMESTER.tasks.map((t) => ({ taskId: t.id, course: t.course, title: t.title, remainingHours: Math.max(0, Math.round((t.hours - (state.minutes.get(t.id) ?? 0) / 60) * 10) / 10), daysLeft: t.daysLeft, kind: t.kind, isCompleted: state.done.has(t.id) })),
		openTasks: open.map((t) => ({ id: t.id, course: t.course, title: t.title, passport: { courseId: t.course, nodeId: t.node, label: t.title } })),
	};
}

export function startMock(port = 0, opts = {}) {
	const logFile = opts.log ?? process.env.MOCK_SF_LOG;
	let fail = opts.fail ?? process.env.MOCK_SF_FAIL === "1";
	const scenario = opts.scenario ?? process.env.MOCK_SF_SCENARIO ?? "single";
	/** The semester's live state: minutes logged per task, tasks whose passport step is done. */
	const state = { minutes: new Map(), done: new Set() };
	/** Every query received, in order, as plain objects. */
	const received = [];
	/** Every POST body received ({ action, params }), and what harness_sync applied: items by ref, minutes, metrics, syncIds. */
	const posts = [];
	const harness = { ids: new Set(), items: new Map(), minutes: [], metrics: {} };
	/** Studying now, as StudyFlow's study_now.js keeps it; opts.noStudyNow plays a StudyFlow from before those actions. */
	let studyNow = null;
	/** setNoPlan(true): the course has no passport items, so every item answers "not found" as StudyFlow does. */
	let noPlan = false;
	const server = http.createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const send = (code, body) => {
			res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
			res.end(JSON.stringify(body));
		};
		if (req.method === "POST" && url.pathname === "/exec") {
			const chunks = [];
			req.on("data", (c) => chunks.push(c));
			req.on("end", () => {
				let body;
				try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send(200, { status: "error", message: "The body is not JSON." }); }
				if (!body || typeof body.action !== "string") return send(200, { status: "error", message: "The body needs an action." });
				posts.push(body);
				if (body.action !== "harness_sync") return send(200, { status: "error", message: `Unknown action: ${body.action}` });
				if (fail) return send(500, { status: "error", message: "Mock failure (MOCK_SF_FAIL)" });
				const p = body.params ?? {};
				const course = String(p.course ?? "").trim().toUpperCase();
				if (!course) return send(200, { status: "error", message: "course is required" });
				const apply = p.apply === true || p.apply === "true";
				const syncId = p.syncId == null ? "" : String(p.syncId).slice(0, 80);
				if (syncId && harness.ids.has(`${course}:${syncId}`)) return send(200, { status: "success", changed: false, changes: [], message: `Sync "${syncId}" was already applied; nothing changed.` });
				const changes = [];
				for (const it of Array.isArray(p.items) ? p.items : []) {
					const label = it.ref ?? "item";
					const key = `${course}:${it.ref}`;
					const before = harness.items.get(key) ?? {};
					if (noPlan) { changes.push(`"${label}": not found, nothing changed`); continue; }
					if (it.fraction !== undefined) {
						if (!(Number(it.fraction) >= 0 && Number(it.fraction) <= 1)) { changes.push(`"${label}": fraction must be 0 to 1`); continue; }
						changes.push(`"${label}": progress ${Math.round((before.fraction ?? 0) * 100)}% -> ${Math.round(Number(it.fraction) * 100)}%`);
					}
					if (it.hours !== undefined) changes.push(`"${label}": hours ${before.hours ?? "none"} -> ${it.hours}${it.hoursWhy ? ` (${it.hoursWhy})` : ""}`);
					if (apply) harness.items.set(key, { ...before, ...(it.state ? { state: it.state } : {}), ...(it.fraction !== undefined ? { fraction: Number(it.fraction) } : {}), ...(it.hours !== undefined ? { hours: Number(it.hours) } : {}) });
				}
				for (const m of Array.isArray(p.minutes) ? p.minutes : []) {
					if (!(Number(m.minutes) > 0)) { changes.push("minutes must be above 0"); continue; }
					changes.push(`${m.minutes} min studied${m.blockId ? ` on block ${m.blockId}` : ""} (${m.course ?? course})`);
					if (apply) harness.minutes.push({ ...m });
				}
				if (p.metrics && typeof p.metrics === "object") {
					changes.push(`metrics kept for ${course}`);
					if (apply) Object.assign(harness.metrics, p.metrics);
				}
				if (apply && syncId) harness.ids.add(`${course}:${syncId}`);
				send(200, { status: apply ? "success" : "preview", changed: apply ? changes.length > 0 : undefined, changes, message: apply ? "Applied." : "PREVIEW, nothing was saved.", ...(apply ? { undoId: `${course}:1` } : {}) });
			});
			return;
		}
		if (req.method !== "GET" || url.pathname !== "/exec") return send(404, { status: "error", message: "Not found" });
		const query = Object.fromEntries(url.searchParams);
		received.push(query);
		const action = query.action;
		const write = action === "log_focus_session" || action === "passport_record_step";
		if (write) {
			if (logFile) fs.appendFileSync(logFile, JSON.stringify(query) + "\n");
			if (fail) return send(500, { status: "error", message: "Mock failure (MOCK_SF_FAIL)" });
		}
		const semester = scenario === "semester";
		if (!opts.noStudyNow) {
			if (action === "study_now_get") return send(200, { status: "success", now: studyNow });
			if (action === "study_now_set") {
				studyNow = { source: query.source === "harness" ? "harness" : "studyflow", label: query.label, course: query.course ?? null, taskId: query.taskId ?? null, blockId: query.blockId ?? null, startedMs: Number(query.startedMs) || Date.now() };
				return send(200, { status: "success", now: studyNow });
			}
			if (action === "study_now_clear") {
				if (studyNow?.source === query.source) studyNow = null;
				return send(200, { status: "success" });
			}
		}
		if (action === "get_cockpit_state") return send(200, { ...(semester ? semesterState(state) : cockpitState()), ...(opts.containers ? { containers: opts.containers } : {}) });
		if (action === "course_renames_get") return opts.renames ? send(200, { status: "success", renames: opts.renames }) : send(200, { status: "error", message: "Unknown action: course_renames_get" });
		if (action === "get_courses") return send(200, { status: "success", ...(opts.courseRows ? { courseRows: opts.courseRows } : {}), courses: opts.courseRows ? opts.courseRows.map((r) => r.name) : semester ? [...SEMESTER.courses, "General"] : ["LINALG", "General"] });
		if (action === "log_focus_session") {
			if (semester && query.taskId) state.minutes.set(query.taskId, (state.minutes.get(query.taskId) ?? 0) + Number(query.minutes || 0));
			return send(200, { status: "success", message: `Logged ${query.minutes} min` });
		}
		if (action === "passport_record_step") {
			if (semester && query.step === "done") {
				const t = SEMESTER.tasks.find((x) => x.course === query.courseId && x.node === query.nodeId);
				if (t) state.done.add(t.id);
			}
			return send(200, { status: "success", message: `Step ${query.step} recorded for ${query.nodeId}` });
		}
		return send(200, { status: "error", message: `Unknown action: ${action}` });
	});
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () => {
			const actual = server.address().port;
			resolve({
				server, port: actual, url: `http://127.0.0.1:${actual}/exec`, received, state, posts, harness,
				setFail(value) { fail = Boolean(value); },
				setNoPlan(value) { noPlan = Boolean(value); },
				close() { return new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }); },
			});
		});
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const wanted = Number(process.argv[2] ?? 0);
	const mock = await startMock(Number.isFinite(wanted) ? wanted : 0);
	console.log(mock.port);
	console.error(`mock StudyFlow at ${mock.url}`);
}
