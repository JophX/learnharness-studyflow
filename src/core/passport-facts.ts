/**
 * What a StudyFlow passport (get_passports `passport`) says about a course's standing: which parts are passed, the history of
 * attempts, and the sitting the learner is aiming at. Pure; StudyFlow owns all of it (rule 45), this only reads.
 *
 * Every attempt state and checkpoint StudyFlow can produce has an explicit mapping (ATTEMPT_STATE_MAP, CHECKPOINT_MAP); the
 * guard test fails when StudyFlow's enum gains a value with none. An attempt is OPEN only while its date is upcoming. A past
 * attempt with no result is AWAITING: the sitting happened (or was handed in), the result is not in. A part with no open dated
 * attempt offers its `laterSittings` (its resits) as the sittings to aim at. The aim is the earliest such sitting of the exam
 * parts not yet passed; other parts' deadlines are only aimed at when no exam part is undated and none has a sitting left.
 */
import type { CourseFacts } from "./course-state.ts";

export interface AwaitingResult {
	name: string;
	nodeId: string;
	attempt: number;
	/** The attempt's date (ms), when it has one. */
	ms?: number;
	/** Whether the learner's own checkpoint says they sat / attended it. */
	sat: boolean;
}

export interface PassportReading {
	sfPlan: CourseFacts["sfPlan"];
	history: CourseFacts["history"];
	sitting: CourseFacts["sitting"];
	/** The sitting aimed at (ms) and whether it is a resit; absent when there is none to aim at. */
	aim?: { ms: number; resit: boolean; attempt: number };
	/** An exam-kind part whose attempt is past and whose result is not recorded. */
	awaiting?: AwaitingResult;
	passed: string[];
	unpassed: string[];
	/** The unpassed parts of exam kind: the only parts a (re-)exam date can still be about. */
	unpassedExams: string[];
	/** The passed parts of exam kind (absent in a reading kept from before 12 Nov: see passedExamsOf). */
	passedExams?: string[];
	partsTotal: number;
}

/**
 * The exams StudyFlow shows passed. A passed exam tested the course's topics, so every topic of the course counts as familiar
 * (user feedback, 12 Nov, of Performance Programming: "I passed with like the minimum ... all the topics there should be marked familiar,
 * but not like very well known"). A reading kept from before passedExams existed has only names: an exam is a part named so.
 */
export function passedExamsOf(r: Pick<PassportReading, "passed" | "passedExams">): string[] {
	return r.passedExams ?? r.passed.filter((n) => /exam/i.test(n));
}

/**
 * Whether StudyFlow shows every topic of the course passed: the course in full (it has parts and none is left), or one of its exams.
 * `what` says it in the learner's words ("you passed the course", "you passed Written exam"). Null otherwise: a passed assignment
 * covers only what it exercised, which the model judges (server/material/connect.ts).
 */
export function topicsPassed(r: Pick<PassportReading, "passed" | "unpassed" | "partsTotal" | "passedExams"> | undefined): { how: "course" | "exam"; what: string } | null {
	if (!r) return null;
	if (r.partsTotal > 0 && r.unpassed.length === 0) return { how: "course", what: "the course" };
	const exams = passedExamsOf(r);
	return exams.length ? { how: "exam", what: exams.join("; ") } : null;
}

/** What an attempt state means for the reader. */
export type AttemptClass =
	| "pending" // not finished: open while the date is upcoming, awaiting once it is past
	| "handed-in" // done on the learner's side (submitted / marked done): awaiting the result
	| "passed"
	| "failed" // closed: a later sitting is the way on
	| "missed" // closed: missed or deferred
	| "closed"; // closed without a verdict (komplettering, skipped)

/** Every attempt state StudyFlow has (rules.js display states plus the older open / upcoming / skipped). */
export const ATTEMPT_STATE_MAP: Readonly<Record<string, AttemptClass>> = {
	not_started: "pending", in_progress: "pending", blocked: "pending", unknown: "pending", open: "pending", upcoming: "pending",
	submitted: "handed-in", awaiting_result: "handed-in", done: "handed-in",
	passed: "passed", failed: "failed", missed: "missed", deferred: "missed",
	komplettering: "closed", skipped: "closed",
};

/** What each checkpoint a StudyFlow attempt carries says. "result" is the verdict; "sat" is the learner's own record of taking part. */
export type CheckpointClass = "prepared" | "took-part" | "handed-in" | "result";
export const CHECKPOINT_MAP: Readonly<Record<string, CheckpointClass>> = {
	registered: "prepared", worked: "prepared",
	sat: "took-part", attended: "took-part", presented: "took-part",
	submitted: "handed-in",
	result: "result",
};

type Attempt = { n?: unknown; state?: unknown; date?: unknown; resit?: unknown; checkpoints?: unknown };
type Node = { name?: unknown; id?: unknown; kind?: unknown; state?: unknown; attempts?: unknown; laterSittings?: unknown; children?: unknown };

const EXAM_KIND = /exam/i;
const kids = (n: Node): Node[] => (Array.isArray(n.children) ? (n.children as Node[]) : []);
const attemptsOf = (n: Node): Attempt[] => (Array.isArray(n.attempts) ? (n.attempts as Attempt[]) : []);
const msOf = (v: unknown): number | undefined => {
	const t = typeof v === "number" ? v : typeof v === "string" && v ? Date.parse(v) : NaN;
	return Number.isFinite(t) ? t : undefined;
};
const leaves = (n: Node): Node[] => (kids(n).length ? kids(n).flatMap(leaves) : [n]);
const cls = (a: Attempt): AttemptClass => ATTEMPT_STATE_MAP[String(a.state)] ?? "pending";
const marks = (a: Attempt): Set<CheckpointClass> => {
	const cp = (a.checkpoints && typeof a.checkpoints === "object" ? a.checkpoints : {}) as Record<string, unknown>;
	const out = new Set<CheckpointClass>();
	for (const [k, v] of Object.entries(cp)) {
		const c = CHECKPOINT_MAP[k];
		if (c && v !== null && v !== undefined && v !== false) out.add(c);
	}
	return out;
};

/** open: still ahead and nothing taken part in; awaiting: the sitting is behind or handed in and there is no verdict; closed: a verdict or a give-up. */
export type AttemptStanding = "open" | "awaiting" | "closed";
export function standing(a: Attempt, nowMs: number): AttemptStanding {
	const c = cls(a);
	if (c !== "pending" && c !== "handed-in") return "closed";
	const m = marks(a);
	if (m.has("result")) return "closed";
	if (c === "handed-in" || m.has("handed-in") || m.has("took-part")) return "awaiting";
	const ms = msOf(a.date);
	if (ms === undefined) return "open";
	return ms >= nowMs - 12 * 3_600_000 ? "open" : "awaiting";
}

function passedItem(n: Node): boolean {
	if (n.state === "done" || n.state === "passed") return true;
	const a = attemptsOf(n);
	if (a.length) return cls(a[a.length - 1]!) === "passed";
	const ls = kids(n).length ? leaves(n) : [];
	return ls.length > 0 && ls.every((l) => l.state === "done");
}

export function readPassport(root: unknown, nowMs: number): PassportReading {
	const items = kids((root ?? {}) as Node);
	if (!items.length) return { sfPlan: "none", history: "first-time", sitting: "none", passed: [], unpassed: [], unpassedExams: [], passedExams: [], partsTotal: 0 };
	const name = (n: Node) => String(n.name ?? n.id ?? "");
	const passed = items.filter(passedItem);
	const unpassed = items.filter((n) => !passedItem(n));
	const all = items.flatMap(attemptsOf);
	const progress = passed.length > 0 || all.length > 0 || items.some((n) => leaves(n).some((l) => l.state === "done"));

	const grace = nowMs - 12 * 3_600_000;
	type Cand = { ms: number; resit: boolean; attempt: number; exam: boolean };
	const cands: Cand[] = [];
	let awaiting: AwaitingResult | undefined;
	let examUndated = false;
	let anyDated = false;
	for (const n of unpassed) {
		const exam = EXAM_KIND.test(String(n.kind ?? ""));
		const at = attemptsOf(n);
		const mine: Cand[] = [];
		let openUndated = false;
		for (const [i, a] of at.entries()) {
			const ms = msOf(a.date);
			if (ms !== undefined) anyDated = true;
			const st = standing(a, nowMs);
			const number = Number(a.n) || i + 1;
			if (st === "open" && ms !== undefined) mine.push({ ms, resit: number > 1 || a.resit === true, attempt: number, exam });
			else if (st === "open") openUndated = true;
			else if (st === "awaiting" && i === at.length - 1 && exam) awaiting = { name: name(n), nodeId: String(n.id ?? ""), attempt: number, ...(ms !== undefined ? { ms } : {}), sat: marks(a).has("took-part") };
		}
		if (!mine.length) {
			const later = Array.isArray(n.laterSittings) ? (n.laterSittings as { dateMs?: unknown }[]) : [];
			for (const l of later) {
				const ms = msOf(l.dateMs);
				if (ms !== undefined) anyDated = true;
				if (ms !== undefined && ms >= grace) mine.push({ ms, resit: true, attempt: at.length + 1, exam });
			}
		}
		cands.push(...mine);
		if (exam && !mine.length && (openUndated || !at.length)) examUndated = true;
	}
	const examCands = cands.filter((c) => c.exam);
	const pool = examCands.length ? examCands : examUndated ? [] : cands;
	const aim = [...pool].sort((x, y) => x.ms - y.ms)[0];
	const sitting: CourseFacts["sitting"] = aim ? (aim.resit ? "resit-upcoming" : "first-upcoming") : examUndated ? "date-unknown" : anyDated || passed.length === items.length ? "all-past" : "none";

	const failed = all.some((a) => cls(a) === "failed");
	const missed = all.some((a) => cls(a) === "missed");
	const history: CourseFacts["history"] = awaiting ? "awaiting-result" : failed ? "failed-before" : missed ? "missed-before" : passed.length > 0 && unpassed.length > 0 ? "partly-passed" : "first-time";
	return {
		sfPlan: progress ? "parts-with-progress" : "parts",
		history, sitting, ...(aim ? { aim: { ms: aim.ms, resit: aim.resit, attempt: aim.attempt } } : {}), ...(awaiting ? { awaiting } : {}),
		passed: passed.map(name), unpassed: unpassed.map(name), unpassedExams: unpassed.filter((n) => EXAM_KIND.test(String(n.kind ?? ""))).map(name), passedExams: passed.filter((n) => EXAM_KIND.test(String(n.kind ?? ""))).map(name), partsTotal: items.length,
	};
}
