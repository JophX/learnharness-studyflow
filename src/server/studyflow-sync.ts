/**
 * B06: telling StudyFlow how far the learner really got (harness_sync, DESIGN 15.3), safely.
 *
 * At the end of a session this records the session's engaged time (B05), builds the payload from the plan, the learner
 * model and the metrics, and queues it. Sending is a dry run first and the apply after it; a failure leaves the payload
 * in the queue with its error, to be retried, never lost. The syncId is the session's, so the same session never counts
 * twice (StudyFlow also ignores a repeated syncId). A pause switch holds everything in the queue.
 *
 * It lives in its own file and its own queue (studyflow/sync-queue.json), apart from the minutes outbox of
 * studyflow.ts, so a held or failing sync never blocks the minutes. The queue entries are logged to sent.jsonl as the
 * outbox's are.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { sessionTimes, engagedMinutes, idleMinutes } from "../core/engaged-time.ts";
import { computeMetrics, readiness, sessionMessage, type MetricSkill } from "../core/progress-metrics.ts";
import { syncProblems, type HarnessSyncAnswer, type HarnessSyncPayload } from "../core/contracts/studyflow-sync.ts";
import { buildHarnessSync, withoutEmptyPlanMetrics, type SyncSkill } from "../core/sync-payload.ts";
import { chatStore } from "../store/chats.ts";
import { getFolder, getPlan } from "../store/folders.ts";
import { appendMetric, readMetrics } from "../store/learner.ts";
import { learnerModel } from "./learner-model.ts";
import { readinessSkill } from "../store/unit-memory.ts";
import { needByConstraints } from "./need-room-feed.ts";
import { adoptEpoch, StudyflowForbidden, StudyflowRefusal, studyflowSettings } from "./studyflow.ts";
import { createQueue, type DeadItem, type Queue } from "./studyflow-outbox.ts";

const DIR = () => path.join(PATHS.data, "studyflow");
const QUEUE = () => path.join(DIR(), "sync-queue.json");
const STATE = () => path.join(DIR(), "sync.json");
const SENT = () => path.join(DIR(), "sent.jsonl");
const DEAD = () => path.join(DIR(), "sync-dead.json");
const DONE = () => path.join(DIR(), "sync-done.json");
/** How many sent syncIds are remembered here (StudyFlow keeps the last 50 per course). */
const KEEP = 200;

export interface SyncQueueItem {
	id: string;
	course: string;
	payload: HarnessSyncPayload;
	/** The smoothed efficiency this payload's hours were based on; kept as the baseline once it is sent. */
	cpi?: number;
	at: string;
	tries: number;
	lastError?: string;
	label: string;
}
interface SyncState {
	paused?: boolean;
	done: string[];
	lastCpi: Record<string, number>;
	/** Per course: the last sync found no passport item for anything it sent (the course has no plan in StudyFlow). */
	noPlan?: Record<string, boolean>;
}

function readJson<T>(file: string, fallback: T): T {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8")) as T;
	} catch {
		return fallback;
	}
}
function writeJson(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
	fs.renameSync(tmp, file);
}
const readState = (): SyncState => ({ done: [], lastCpi: {}, ...readJson<Partial<SyncState>>(STATE(), {}) });

export interface SyncResult { id: string; ok: boolean; message: string; /** Item refs StudyFlow has no passport item for. */ missing?: string[]; dead?: boolean }

/**
 * The sync queue is the same durable queue as the minutes outbox (studyflow-outbox.ts), with its own files and sender:
 * ordered per course, refusals dead-lettered and shown, retried on the relay timer; a "forbidden" answer (a StudyFlow that is not
 * deployed with the newer rules yet) is waited out with backoff and nothing counted.
 */
type SyncMem = { dir: string; q: Queue } | null;
const syncMem: { v: SyncMem } = ((globalThis as typeof globalThis & { __lhSfSync?: { v: SyncMem } }).__lhSfSync ??= { v: null });
export function syncOutbox(): Queue {
	if (syncMem.v?.dir === DIR()) return syncMem.v.q;
	// Entries queued before the shared queue ({id, course, payload, cpi, ...}) are carried over as they are, in order.
	const legacy = readJson<unknown>(QUEUE(), null);
	if (Array.isArray(legacy) && legacy.some((x) => x && typeof x === "object" && !("action" in x))) {
		writeJson(QUEUE(), legacy.map((x: Record<string, unknown>) => ("action" in x ? x : {
			id: x.id, action: "harness_sync", kind: "teaching-progress", group: x.course, method: "post",
			params: { course: x.course, payload: x.payload, ...(typeof x.cpi === "number" ? { cpi: x.cpi } : {}) },
			at: x.at, tries: Number(x.tries) || 0, label: x.label, ...(x.lastError ? { lastError: x.lastError } : {}),
		})));
	}
	const q = createQueue({
		file: QUEUE(), deadFile: DEAD(), sentFile: SENT(), doneFile: DONE(),
		connected: () => Boolean(studyflowSettings().execUrl),
		paused: syncPaused,
		send: async (item) => {
			const payload = withoutEmptyPlanMetrics(item.params.payload as HarnessSyncPayload);
			const { reply, missing } = await sendSync(payload);
			return { ...(reply as unknown as Record<string, unknown>), missing };
		},
		isRefusal: (e) => e instanceof StudyflowRefusal,
		holdOff: (e) => e instanceof StudyflowForbidden,
		revive: (d) => /forbidden|unauthori[sz]ed|owner key|admin key/i.test(`${d.reason} ${d.lastError ?? ""}`),
		afterSend: (item, reply) => {
			adoptEpoch(reply);
			const course = String(item.params.course ?? "");
			const payload = item.params.payload as HarnessSyncPayload;
			const missing = Array.isArray(reply.missing) ? reply.missing : [];
			const state = readState();
			const cpi = typeof item.params.cpi === "number" ? item.params.cpi : undefined;
			writeJson(STATE(), {
				...state, done: [...state.done, item.id].slice(-KEEP),
				lastCpi: { ...state.lastCpi, ...(cpi !== undefined ? { [course]: cpi } : {}) },
				noPlan: { ...(state.noPlan ?? {}), [course]: (payload.items?.length ?? 0) > 0 && missing.length >= (payload.items?.length ?? 0) },
			});
		},
	});
	syncMem.v = { dir: DIR(), q };
	return q;
}

export function syncQueue(): SyncQueueItem[] {
	return syncOutbox().items().map((x) => ({
		id: x.id, course: String(x.params.course ?? ""), payload: x.params.payload as HarnessSyncPayload,
		...(typeof x.params.cpi === "number" ? { cpi: x.params.cpi } : {}),
		at: x.at, tries: x.tries, label: x.label, ...(x.lastError ? { lastError: x.lastError } : {}),
	}));
}
/** Syncs StudyFlow refused for good: shown with Try again and Drop. */
export function deadSyncs(): DeadItem[] {
	return syncOutbox().dead();
}
export function syncPaused(): boolean {
	return readState().paused === true;
}
/** The pause switch: while on, syncs wait in the queue and nothing is sent. */
export function setSyncPaused(paused: boolean): void {
	writeJson(STATE(), { ...readState(), paused });
}

async function post(action: string, params: object): Promise<Record<string, unknown>> {
	const execUrl = studyflowSettings().execUrl;
	if (!execUrl) throw new Error("StudyFlow is not connected.");
	const res = await fetch(execUrl, { method: "POST", redirect: "follow", signal: AbortSignal.timeout(60_000), headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action, params }) });
	const text = await res.text();
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(text) as Record<string, unknown>;
	} catch {
		throw new Error(`StudyFlow did not answer the sync with data (HTTP ${res.status}). Is the newest version deployed?`);
	}
	if (body.status === "forbidden") throw new StudyflowForbidden(String(body.message ?? body.error ?? "StudyFlow refused the sync (not authorised)."));
	if (body.status === "error") throw new StudyflowRefusal(String(body.message ?? body.error ?? `StudyFlow refused the sync (HTTP ${res.status}).`));
	if (!res.ok) throw new Error(`StudyFlow answered the sync with HTTP ${res.status}.`);
	return body;
}

/** The dry run first: it must answer a preview. Only then the same payload with apply: true. */
async function sendSync(payload: HarnessSyncPayload): Promise<{ reply: HarnessSyncAnswer; missing: string[] }> {
	const preview = (await post("harness_sync", { ...payload, apply: false })) as unknown as HarnessSyncAnswer;
	if (preview.status !== "preview" && !(preview.status === "success" && preview.changed === false)) throw new Error(`StudyFlow did not answer the dry run with a preview (${String(preview.status)}).`);
	const reply = (await post("harness_sync", { ...payload, apply: true })) as unknown as HarnessSyncAnswer;
	/* StudyFlow names an item it could not find ("<ref>: not found"): the course has no passport item for it yet. */
	const changes = [...(preview.changes ?? []), ...(reply.changes ?? [])].map(String);
	const missing = (payload.items ?? []).map((i) => i.ref).filter((ref): ref is string => !!ref && changes.some((c) => c.includes(ref) && /not found/.test(c)));
	return { reply, missing };
}

/** What the session report says when the course has no plan in StudyFlow to receive the progress. */
export const NOT_SYNCED_NO_PLAN = "not synced: this course has no plan in StudyFlow yet; set it up from its folder.";
export const NOT_SYNCED_NO_LINK = "not synced: this course is not linked to a StudyFlow course; link it from its folder.";
export const NOT_SYNCED_OFFLINE = "not synced: StudyFlow is not connected.";

/** Sends what waits, per course in order; a failing course never holds another back. Nothing is sent while paused. */
export async function flushSyncs(opts: { due?: boolean; force?: boolean } = {}): Promise<SyncResult[]> {
	return (await syncOutbox().flush(opts)).map((r) => ({
		id: r.id, ok: r.ok, message: r.ok ? String(r.reply?.message ?? "Synced with StudyFlow.") : r.message,
		...(r.ok ? { missing: Array.isArray(r.reply?.missing) ? (r.reply!.missing as string[]) : [] } : {}),
		...(r.dead ? { dead: true } : {}),
	}));
}

export interface FinishedSession {
	folder: string;
	chat?: string;
	/** The minutes the timer showed; used when the chat has too few events to count engaged time. */
	minutes: number;
	/** The session record's id: the base of the stable syncId. */
	sessionId: string;
	/** The StudyFlow block the session ran in, so its minutes are counted once. */
	blockId?: string;
	now?: string;
}
export interface SessionSyncResult {
	engagedMin: number;
	earnedMin: number;
	/** The end-of-session message (DESIGN 3.2, S05's wording); under 20 engaged minutes only the "too early" note. */
	message: string;
	/** Why nothing reached StudyFlow, in the words the report shows; absent when it did or is waiting to. */
	notSynced?: string;
	/** Set when a sync was made for StudyFlow. */
	syncId?: string;
	/** The sync still waits (offline, failed or paused). */
	queued: boolean;
	problems?: string[];
}

/**
 * Closes a session: engaged time from the chat's events, the metrics line, the message, and the sync to StudyFlow
 * (queued, then sent now unless paused or offline). The same session id is handled once.
 */
export async function finishSessionSync(s: FinishedSession, opts: { waitMs?: number } = {}): Promise<SessionSyncResult> {
	const syncId = `hx-${s.sessionId}`;
	const state = readState();
	if (state.done.includes(syncId) || syncOutbox().wasSent(syncId) || syncQueue().some((q) => q.id === syncId)) {
		return { engagedMin: 0, earnedMin: 0, message: "", syncId, queued: syncQueue().some((q) => q.id === syncId) };
	}
	const nowIso = s.now ?? new Date().toISOString();
	const nowMs = Date.parse(nowIso);
	const folder = getFolder(s.folder);
	const plan = getPlan(s.folder);
	const times = s.chat ? sessionTimes(chatStore.getChat(s.chat)?.messages ?? []) : [];
	const engagedMin = times.length >= 2 ? engagedMinutes(times) : s.minutes;
	const idleMin = times.length >= 2 ? idleMinutes(times) : 0;
	const startMs = times.length >= 2 ? Math.min(...times) : nowMs - s.minutes * 60_000;

	// The learner model's own record of each unit: p and mastery from judged answers only (a claim, a card or a pass never counts as
	// progress sent to StudyFlow), the memory from judged rows and reviews.
	const records = learnerModel({ now: new Date(nowIso) }).records(s.folder);
	const skills: SyncSkill[] = (plan?.modules ?? []).flatMap((mod) => mod.skills.map((k) => {
		const r = records[k.id];
		return {
			id: k.id, module: mod.id, plannedMin: k.plannedMin, mastered: r?.mastered ?? false,
			...(r?.masteredAt ? { masteredAt: r.masteredAt } : {}),
			...(mod.targetDate ? { targetDate: mod.targetDate } : {}),
			examWeight: k.examWeight, p: r?.p ?? 0.15,
			...(r && readinessSkill(r) ? { stability: readinessSkill(r)!.stability, lastAt: readinessSkill(r)!.lastAt } : {}),
		};
	}));
	const before = computeMetrics({ skills: skills.map((k): MetricSkill => ({ ...k, mastered: k.mastered && !!k.masteredAt && Date.parse(k.masteredAt) < startMs })), actualMin: 0, now: nowMs });
	const sessions = [...readMetrics(s.folder).map((m) => ({ at: m.at, engagedMin: m.engagedMin })), { at: nowIso, engagedMin }];
	const now = computeMetrics({ skills, sessions, now: nowMs });
	appendMetric({ folder: s.folder, at: nowIso, chat: s.chat ?? "", engagedMin, ev: now.ev, ac: now.ac, bac: now.bac });

	const earnedMin = Math.max(0, now.ev - before.ev);
	const insession = Object.entries(records).flatMap(([id, r]) => r.evidence.filter((e) => Date.parse(e.at) >= startMs).map((e) => ({ id, e })));
	const missCount = new Map<string, number>();
	for (const { id, e } of insession) if (!e.correct) missCount.set(id, (missCount.get(id) ?? 0) + 1);
	const statement = new Map((plan?.modules ?? []).flatMap((mod) => mod.skills.map((k) => [k.id, k.statement] as const)));
	const assumedBy = (id: string) => (plan?.modules ?? []).flatMap((mod) => mod.skills.filter((k) => k.requires.includes(id)).map((k) => k.id));
	const ready = readiness(skills.map((k) => ({ id: k.id, weight: k.examWeight ?? 0, p: k.mastered ? Math.max(k.p ?? 0, 0.95) : (k.p ?? 0), ...(k.stability && k.lastAt ? { stability: k.stability, lastAt: k.lastAt } : {}) })), nowMs);
	const message = sessionMessage({
		engagedMin, earnedMin, idleMin,
		misses: [...missCount].map(([skill, count]) => ({ skill, statement: statement.get(skill) ?? skill, count, prerequisiteOf: assumedBy(skill) })),
		answers: insession.length, correct: insession.filter((x) => x.e.correct).length,
		remainingMin: Math.max(0, now.bac - now.ev), etcMin: now.etcMin, subject: folder?.title ?? "the course",
		...(ready ? { readiness: { now: ready.pessimistic } } : {}),
	});
	const result: SessionSyncResult = { engagedMin, earnedMin, message, queued: false };

	const code = folder?.studyflowCode;
	if (!code) return { ...result, notSynced: NOT_SYNCED_NO_LINK };
	if (!studyflowSettings().execUrl) return { ...result, notSynced: NOT_SYNCED_OFFLINE };
	const baseline = state.lastCpi[code] ?? 1;
	const checkpoint = (plan?.modules ?? []).some((mod) => {
		const own = skills.filter((k) => k.module === mod.id);
		return own.length > 0 && own.every((k) => k.mastered) && own.some((k) => k.masteredAt && Date.parse(k.masteredAt) >= startMs);
	});
	const sendHours = checkpoint || Math.abs(now.cpiSmoothed - baseline) >= 0.1;
	// D03: a piece of work that cannot start on time is told to StudyFlow as a not-before (needBySync's constraints).
	const constraints = plan?.lectures?.length ? await needByConstraints(s.folder, plan, new Set(skills.filter((k) => k.mastered || (k.p ?? 0) >= 0.6).map((k) => k.id)), new Date(nowMs)) : [];
	const payload = buildHarnessSync({
		course: code, syncId, folder: s.folder, skills, sessions, engagedMin, blockId: s.blockId, now: nowIso, sendHours,
		...(constraints.length ? { constraints } : {}),
		...(folder?.examDate ? { examDate: folder.examDate } : {}),
	});
	const problems = syncProblems(payload);
	if (problems.length) return { ...result, problems };
	syncOutbox().enqueue({ id: syncId, action: "harness_sync", kind: "teaching-progress", group: code, method: "post", params: { course: code, payload, ...(sendHours ? { cpi: now.cpiSmoothed } : {}) }, at: nowIso, label: `${folder?.title ?? s.folder}` });
	// Sent now, but the caller waits at most `waitMs` (the Finish dialog never waits for the dry run and the apply).
	const flush = flushSyncs();
	const sent = (await (opts.waitMs === undefined ? flush : Promise.race([flush, new Promise<SyncResult[]>((r) => { setTimeout(() => r([]), opts.waitMs); })]))).find((r) => r.id === syncId);
	// Not answered yet: what the course's last sync found stands.
	const noPlan = sent ? !!sent.ok && (payload.items?.length ?? 0) > 0 && (sent.missing?.length ?? 0) >= (payload.items?.length ?? 0) : readState().noPlan?.[code] === true;
	return { ...result, syncId, queued: syncQueue().some((q) => q.id === syncId), ...(noPlan ? { notSynced: NOT_SYNCED_NO_PLAN } : {}) };
}
