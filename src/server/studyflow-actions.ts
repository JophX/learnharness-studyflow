/**
 * The general StudyFlow bridge, server side (agent/tools/studyflow.ts is its tool surface). Nothing here names a StudyFlow
 * action to allow: StudyFlow serves its own catalog (describe_actions: name, aliases, kind read|write|admin|destructive,
 * param names, undo, idempotent) and the class decides. read and write run; admin and destructive are refused with a reason.
 * Until StudyFlow serves the catalog, a fallback of the reads this app already knows is used, and the tool says so.
 *
 * Every write is bracketed by fresh reads of the day(s) it touches (studyflow-verify.ts): the answer says what StudyFlow
 * moved and what still overlaps. A write whose answer is lost (timeout) is read back, a bounded number of times, and the
 * tool says what is true: done, not done (then sent once more, only because the read shows it did not land), or StudyFlow
 * down. Timeouts fit the action (a replanning write 90 s). studyflow_actions carries the primer (studyflow-primer.ts).
 * After a write: caches dropped (the views re-read), the inverse kept when the reply gives one (undo, before, from*), and
 * studyflow_undo replays it. Idempotent writes that fail to reach StudyFlow wait in the outbox; any other write is sent once.
 * A write that is not idempotent (additive, like log_focus_session) is never sent twice with the same parameters within
 * ten minutes, so a retried turn cannot double count.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { StudyflowBridge } from "../agent/tools/studyflow.ts";
import { dropStudyflowCaches, enqueueOutbox, flushOutbox, noteOwnWrite, post, relayCourseRename, relayExamDate, relayLessonDone, StudyflowBusy, StudyflowForbidden, StudyflowRefusal, studyflowCall, studyflowSettings, studyflowToday } from "./studyflow.ts";
import { listFolders } from "../store/folders.ts";
import { chatStore } from "../store/chats.ts";
import { assistantRefusal } from "./studyflow-relay.ts";
import { matchWork } from "../core/work-match.ts";
import { ACTION_NOTES, REPLANNING, STUDYFLOW_PRIMER } from "./studyflow-primer.ts";
import { changeReport, dayLabel, landedIn, readWindow, windowOf, type DayRead, type Landed } from "./studyflow-verify.ts";

export type ActionKind = "read" | "write" | "admin" | "destructive";
export interface SfAction { name: string; aliases: string[]; kind: ActionKind; params: string[]; description?: string; undo?: { via: string; reply: string[]; note?: string }; idempotent: boolean; replaces?: boolean; dryRun?: boolean; /** StudyFlow says the action runs its scheduler (replans). */ replans?: boolean }
export interface Catalog { actions: SfAction[]; source: "studyflow" | "fallback"; at: number }

/** StudyFlow's own client treats these two as durable ticks; a repeat changes nothing (the catalog's `idempotent` says the rest). */
const DURABLE = new Set(["reflect_session", "mark_lecture"]);
/** Never accepted as a parameter, whatever the catalog lists: the bridge never carries an admin key. */
const SECRET_PARAMS = new Set(["key", "secret", "token", "admin_key"]);
const CATALOG_TTL_MS = 3 * 3_600_000;
const FALLBACK_TTL_MS = 5 * 60_000;
const REPEAT_WINDOW_MS = 10 * 60_000;
const MAX_REPLY_CHARS = 12_000;

const read = (name: string, params: string[], description?: string): SfAction => ({ name, aliases: [], kind: "read", params, ...(description ? { description } : {}), idempotent: false });
const FALLBACK: SfAction[] = [
	read("get_cockpit_state", ["targetDateMs", "days", "days_back", "startDateMs", "endDateMs"], "Blocks (dayStream), open work, exams for a day or a range."),
	read("get_progress", ["days"], "The per-day study log, up to 90 days back."),
	read("get_courses", []),
	read("study_now_get", [], "What is being studied right now."),
	read("course_renames_get", []),
];

const DIR = () => path.join(PATHS.data, "studyflow");
const UNDO = () => path.join(DIR(), "undo.json");
const CALLS = () => path.join(DIR(), "ai-calls.json");
const readJson = <T>(file: string, fallback: T): T => { try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return fallback; } };
const writeJson = (file: string, value: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 1)); };

let catalogMem: Catalog | null = null;
export function resetCatalog(): void { catalogMem = null; }

const KINDS = new Set(["read", "write", "admin", "destructive"]);
function normalize(list: unknown): SfAction[] {
	if (!Array.isArray(list)) return [];
	return list.flatMap((raw): SfAction[] => {
		if (!raw || typeof raw !== "object") return [];
		const a = raw as Record<string, unknown>;
		if (typeof a.name !== "string" || !a.name || !KINDS.has(String(a.kind))) return [];
		const params = Array.isArray(a.params) ? a.params.map((p) => (typeof p === "string" ? p : String((p as { name?: unknown })?.name ?? ""))).filter(Boolean) : [];
		return [{
			name: a.name, kind: a.kind as ActionKind, params,
			aliases: Array.isArray(a.aliases) ? a.aliases.filter((x): x is string => typeof x === "string") : [],
			...(typeof a.description === "string" ? { description: a.description } : {}),
			...(typeof a.undo === "string" ? { undo: { via: a.undo, reply: [] } } : a.undo && typeof (a.undo as { via?: unknown }).via === "string" ? { undo: { via: String((a.undo as { via: string }).via), reply: Array.isArray((a.undo as { reply?: unknown }).reply) ? ((a.undo as { reply: unknown[] }).reply.filter((x): x is string => typeof x === "string")) : [], ...(typeof (a.undo as { note?: unknown }).note === "string" ? { note: (a.undo as { note: string }).note } : {}) } } : {}),
			idempotent: a.idempotent === true || DURABLE.has(a.name),
			...(a.replaces === true ? { replaces: true } : {}),
			...(a.dryRun === true ? { dryRun: true } : {}),
			...(a.replans === true || a.engine === true ? { replans: true } : {}),
		}];
	});
}

export async function loadCatalog(force = false): Promise<Catalog> {
	const ttl = catalogMem?.source === "studyflow" ? CATALOG_TTL_MS : FALLBACK_TTL_MS;
	if (!force && catalogMem && Date.now() - catalogMem.at < ttl) return catalogMem;
	try {
		const reply = await studyflowCall("describe_actions", {}, 25_000);
		const actions = normalize(reply.actions);
		if (actions.length) return (catalogMem = { actions, source: "studyflow", at: Date.now() });
	} catch (e) {
		if (!(e instanceof StudyflowRefusal) && catalogMem?.source === "studyflow") return catalogMem; // offline: the last real catalog still stands
	}
	return (catalogMem = { actions: FALLBACK, source: "fallback", at: Date.now() });
}

const find = (cat: Catalog, name: string): SfAction | undefined => {
	const n = name.trim().toLowerCase();
	return cat.actions.find((a) => a.name.toLowerCase() === n) ?? cat.actions.find((a) => a.aliases.some((x) => x.toLowerCase() === n));
};

export function catalogText(cat: Catalog): string {
	// One line per action: name, kind, parameters, then what it does and its side effects (the primer's line, else StudyFlow's note).
	const line = (a: SfAction) => {
		const note = ACTION_NOTES[a.name] ?? a.description ?? "";
		return `${a.name} [${a.kind}${a.kind === "write" && replansOf(a) ? ", replans" : ""}] (${a.params.join(", ")})${note ? ` ${note}` : ""}`;
	};
	const usable = cat.actions.filter((a) => (a.kind === "read" || a.kind === "write") && !assistantRefusal([a.name, ...a.aliases]));
	const head = cat.source === "studyflow"
		? "StudyFlow's own list of actions. Reads and writes can be run with the studyflow tool; admin and destructive ones are not available here."
		: "StudyFlow did not describe its actions (an older version): this is only the reads this app already knows, so there are no writes to offer until StudyFlow is updated. Tell the learner that plainly if they asked for a change.";
	// Writes first (what the assistant does), then reads; described ones before the rest.
	const order = (a: SfAction) => (a.kind === "write" ? 0 : 2) + (ACTION_NOTES[a.name] ? 0 : 1);
	return [STUDYFLOW_PRIMER, "", head, ...[...usable].sort((x, y) => order(x) - order(y)).map(line), cat.actions.length > usable.length ? `(${cat.actions.length - usable.length} admin, destructive, replanning, settings and maintenance actions exist and are done in StudyFlow itself.)` : ""].filter((x, i) => x || i === 1).join("\n");
}

const REFUSAL: Record<"admin" | "destructive", string> = {
	admin: "is an administrative action (settings, setup, planning machinery). The learner does that in StudyFlow itself.",
	destructive: "removes or wipes things. It is not available from here; the learner does that in StudyFlow itself.",
};

type Params = Record<string, string | number | boolean>;
const wire = (p: Params) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === "boolean" ? String(v) : v])) as Record<string, string | number>;
const hash = (action: string, p: Params) => crypto.createHash("sha1").update(action + JSON.stringify(Object.keys(p).sort().map((k) => [k, p[k]]))).digest("hex").slice(0, 16);

/**
 * One undoable change. `own`: the inverse removes an item the assistant (or the app's relay) itself created, through
 * StudyFlow's matching delete. That is not a general delete: it runs only from this log, only on the id StudyFlow returned
 * for the creation, (StudyFlow lets the app call delete_event and delete_task without a key since 12 Nov, deployed @491).
 */
interface UndoEntry {
	at: string; label: string; action: string; params: Params; own?: true;
	/** The chat whose assistant made the change: "undo that" means the newest change made in that chat (F-F-04). */
	chat?: string;
	/** The change has no automatic undo (why): kept so "undo that" names it instead of reaching past it to an older one. */
	none?: string;
}
const UNDO_KEEP = 20;
const pushUndo = (entry: UndoEntry) => writeJson(UNDO(), [...readJson<UndoEntry[]>(UNDO(), []), entry].slice(-UNDO_KEEP));

/**
 * The removal of an item a write just created: the reply names a new task or event id (one the write did not name), and
 * StudyFlow's catalog has a delete that takes that id. A task first, since removing a task removes its own calendar entry.
 */
export function removalOf(cat: Catalog, params: Params, reply: Record<string, unknown>): { action: string; params: Params } | null {
	for (const key of ["taskId", "eventId"]) {
		const v = reply[key];
		if (typeof v !== "string" || !v || Object.values(params).includes(v)) continue;
		const del = cat.actions.find((x) => /^delete_/i.test(x.name) && x.params.includes(key));
		if (del) return { action: del.name, params: { [key]: v, ...(del.params.includes("confirm") ? { confirm: true } : {}) } };
	}
	return null;
}

function inverseOf(action: string, params: Params, reply: Record<string, unknown>, undo?: SfAction["undo"], accepts: readonly string[] = []): { action: string; params: Params } | null {
	// The fallbacks below replay the same action: only parameters it takes (an empty list: StudyFlow did not say, so all are kept).
	const takes = (o: Params): Params => (accepts.length ? Object.fromEntries(Object.entries(o).filter(([k]) => accepts.includes(k))) : o);
	const clean = (o: Record<string, unknown>): Params => Object.fromEntries(Object.entries(o).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))) as Params;
	const u = reply.undo;
	if (u && typeof u === "object" && typeof (u as { action?: unknown }).action === "string") return { action: (u as { action: string }).action, params: clean((u as { params?: Record<string, unknown> }).params ?? {}) };
	const ids = Object.fromEntries(Object.entries(params).filter(([k]) => /id$/i.test(k)));
	if (undo?.reply.length) {
		const back: Params = {};
		for (const f of undo.reply) { const v = reply[f]; if (v && typeof v === "object" && !Array.isArray(v)) Object.assign(back, clean(v as Record<string, unknown>)); else if (["string", "number", "boolean"].includes(typeof v)) back[f] = v as string | number | boolean; }
		if (Object.keys(back).length) return { action: undo.via, params: { ...ids, ...back } };
	}
	if (typeof reply.fromStartMs === "number" && typeof reply.fromEndMs === "number" && (!accepts.length || (accepts.includes("startMs") && accepts.includes("endMs")))) return { action, params: { ...ids, startMs: reply.fromStartMs, endMs: reply.fromEndMs } };
	if (reply.before && typeof reply.before === "object" && !Array.isArray(reply.before)) {
		const back = takes(clean(reply.before as Record<string, unknown>));
		if (Object.keys(back).length) return { action, params: { ...ids, ...back } };
	}
	return null;
}

const show = (o: unknown) => { const s = JSON.stringify(o); return s.length > 400 ? s.slice(0, 400) + "..." : s; };

/** An ISO time, or null for anything that is not a real time (a reply may leave a field out: never a thrown "Invalid time value"). */
const isoOf = (v: unknown): string | null => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN; return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null; };

/** What was asked, in words, for a reply that says nothing itself (create_event answers only ids). */
function asked(action: string, params: Params): string {
	if (action === "create_event" && typeof params.title === "string") {
		const s = Date.parse(String(params.startTime ?? "")), e = Date.parse(String(params.endTime ?? ""));
		const t = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
		return `Added "${params.title}"${Number.isFinite(s) ? ` ${dayLabel(s)} ${t(s)}${Number.isFinite(e) ? `–${t(e)}` : ""}` : ""}.`;
	}
	if (action === "add_task" && typeof params.title === "string") return `Added the task "${params.title}".`;
	return `${action}: done.`;
}

function describeChange(action: string, reply: Record<string, unknown>, params: Params = {}): string {
	const parts = [typeof reply.message === "string" && reply.message ? reply.message : asked(action, params)];
	if (reply.before !== undefined && reply.after !== undefined) parts.push(`Before: ${show(reply.before)}. After: ${show(reply.after)}.`);
	else { const was = isoOf(reply.fromStartMs), now = isoOf(reply.startMs); if (was && now && was !== now) parts.push(`It was at ${was}, now ${now}.`); }
	return parts.join(" ");
}

/**
 * How long a call may take, from what StudyFlow's writes really cost (measured 9 Nov 2026 and StudyFlow's own records):
 * a call costs ~3.5-6 s of Apps Script start and round trip (reads measured 4.1-6.1 s; log_focus_session 4.4-7.4 s); a write
 * that runs the scheduler waits up to 15 s for its lock and a replan is 30-60 s on the server (create_event of 9 Nov: its
 * replan finished 37 s after the call began, then the cockpit was rebuilt). So: replanning writes 90 s, other writes 40 s
 * (passport and block writes wait up to 15 s for a lock), reads 30 s.
 */
export const TIMEOUTS = { read: 30_000, write: 40_000, replan: 90_000 };
export const replansOf = (a: SfAction): boolean => a.replans === true || REPLANNING.has(a.name) || a.params.includes("skipEngine");
export const timeoutOf = (a: SfAction): number => (a.kind === "read" ? TIMEOUTS.read : replansOf(a) ? TIMEOUTS.replan : TIMEOUTS.write);

async function send(action: string, params: Params, timeoutMs: number = TIMEOUTS.write): Promise<Record<string, unknown>> {
	try {
		const r = await studyflowCall(action, wire(params), timeoutMs);
		if (r.ok === false) throw new StudyflowRefusal(String(r.message ?? `StudyFlow did not do ${action}.`));
		return r;
	} catch (e) {
		if (e instanceof StudyflowRefusal && /unknown action/i.test(e.message)) resetCatalog();
		throw e;
	}
}

/** A string parameter that holds a JSON object or list (a patch) is sent as the structure it is. */
const structured = (p: Params): Record<string, unknown> => Object.fromEntries(Object.entries(p).map(([k, v]) => {
	if (typeof v === "string" && /^\s*[[{]/.test(v)) { try { return [k, JSON.parse(v)]; } catch { /* plain text */ } }
	return [k, v];
}));

/** A whole-item write: previewed first (dryRun), refused when the preview removes anything, as the course builder's own dry run does. */
async function sendReplacing(action: string, body: Record<string, unknown>, timeoutMs = 60_000): Promise<Record<string, unknown>> {
	const preview = await post(action, { ...body, dryRun: true }, 45_000);
	const removed = ((preview.extra ?? {}) as { diff?: { removed?: unknown[] } }).diff?.removed ?? [];
	if (removed.length) throw new StudyflowRefusal(`Not done: "${action}" replaces the whole item and its preview would remove ${removed.length} part(s) of it. Change one field with a field-level action instead, never by rewriting the whole item.`);
	if (preview.status !== "preview" && preview.status !== "success") throw new StudyflowRefusal(`Not done: StudyFlow's preview of "${action}" did not pass (${String(preview.message ?? preview.status)}).`);
	return post(action, { ...body, dryRun: false }, Math.max(timeoutMs, 60_000));
}

/** The checking reads after an unclear write: this many, this far apart (bounded; no model calls). Test seam. */
export const VERIFY = { tries: 3, gapMs: 10_000 };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isTimeout = (e: unknown) => /timeout|timed out|aborted/i.test(errText(e)) || (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError"));

/** Fresh reads until the intended effect shows (or the tries run out). null: StudyFlow could not be read at all. */
async function verify(name: string, params: Params, before: DayRead | null, win: { fromMs: number; toMs: number }, raw: boolean, tries = VERIFY.tries): Promise<{ result: Landed; after: DayRead } | null> {
	let last: { result: Landed; after: DayRead } | null = null;
	for (let i = 0; i < tries; i++) {
		if (i > 0) await pause(VERIFY.gapMs);
		try {
			const after = await readWindow(win.fromMs, win.toMs, raw);
			last = { result: landedIn(name, params, before, after), after };
			if (last.result.landed === true) return last;
		} catch { /* unreadable this time; the next try may read */ }
	}
	return last;
}

const ledger = () => Object.fromEntries(Object.entries(readJson<Record<string, number>>(CALLS(), {})).filter(([, t]) => Date.now() - t < REPEAT_WINDOW_MS));
const forget = (id: string) => writeJson(CALLS(), Object.fromEntries(Object.entries(ledger()).filter(([k]) => k !== id)));

/** One action through the gate. `recordUndo` is false when replaying an undo. */
export async function runAction(action: string, params: Params, recordUndo = true, chat?: string): Promise<string> {
	if (!studyflowSettings().execUrl) throw new Error("StudyFlow is not connected.");
	let cat = await loadCatalog();
	let a = find(cat, action);
	if (!a && cat.source === "studyflow") { cat = await loadCatalog(true); a = find(cat, action); }
	if (!a) throw new Error(`StudyFlow has no action "${action}" that this bridge offers.${cat.source === "fallback" ? " StudyFlow has not described its actions (an older version), so only reads are available." : ""} Call studyflow_actions to see what exists.`);
	if (a.kind === "admin" || a.kind === "destructive") throw new Error(`Not done: "${a.name}" ${REFUSAL[a.kind]}`);
	const bad = Object.keys(params).filter((k) => SECRET_PARAMS.has(k.toLowerCase()) || (a!.params.length > 0 && !a!.params.includes(k)));
	if (bad.length) throw new Error(`"${a.name}" does not take ${bad.join(", ")}. Its parameters: ${a.params.join(", ") || "none"}.`);

	// The relay registry's exclusions (replans, settings, StudyFlow's machinery) are refused too, whatever their class says.
	const excluded = assistantRefusal([a.name, ...a.aliases]);
	if (a.kind === "read") {
		if (excluded) throw new Error(`Not done: "${a.name}" is not offered here. ${excluded}`);
		const text = JSON.stringify(await send(a.name, params, TIMEOUTS.read));
		return text.length > MAX_REPLY_CHARS ? `${text.slice(0, MAX_REPLY_CHARS)}\n[cut at ${MAX_REPLY_CHARS} characters: ask again with a narrower range or fewer parameters]` : text;
	}

	if (a.replaces && !a.dryRun) throw new Error(`Not done: "${a.name}" replaces a whole item and StudyFlow offers no preview of it, so it is not available from here. The learner does that in StudyFlow itself; for one field use a field-level action.`);
	if (excluded) throw new Error(`Not done: "${a.name}" is not offered here. ${excluded}`);
	const name = a.name;
	const replans = replansOf(a);
	const timeoutMs = timeoutOf(a);
	const raw = Boolean(find(cat, "inspect_calendar_events"));
	const win = windowOf(name, params, replans);
	// The intent key: the same action with the same parameters is one intent. It names the outbox entry and the repeat
	// ledger entry, and is sent as requestId when StudyFlow's catalog takes one (so StudyFlow itself can dedupe).
	const id = `ai-${hash(name, params)}`;
	const wired: Params = a.params.includes("requestId") ? { ...params, requestId: id } : params;

	if (!a.idempotent && recordUndo) {
		const last = ledger()[id];
		if (last) {
			// Sent before: look rather than refuse blindly. There: say so. Verifiably not there: it may go again.
			const seen = await verify(name, params, null, win, raw, 1);
			if (seen?.result.landed === true) return `Already done: this exact "${name}" was sent at ${new Date(last).toLocaleTimeString()} and StudyFlow has it (checked now: ${seen.result.how}). Nothing was sent again. ${changeReport(null, seen.after, false)}`;
			if (seen?.result.landed !== false) throw new Error(`Not repeated: this exact "${name}" was already sent at ${new Date(last).toLocaleTimeString()} and it adds up, so sending it again would count twice. If the learner means a second one, change a parameter.`);
		}
	}

	// The day(s) as they are just before the write, read fresh (a failed read only means moves cannot be listed).
	const before = await readWindow(win.fromMs, win.toMs, raw).catch(() => null);
	// Recorded BEFORE sending: a write whose answer is lost (a timeout) is still known to have been sent, so a repeat checks first.
	if (!a.idempotent && recordUndo) writeJson(CALLS(), { ...ledger(), [id]: Date.now() });
	const sendOnce = (): Promise<Record<string, unknown>> => (a!.replaces ? sendReplacing(name, structured(wired), timeoutMs) : send(name, wired, timeoutMs));

	let reply: Record<string, unknown> | null = null;
	let unclear = "";
	try {
		reply = await sendOnce();
	} catch (e) {
		if (e instanceof StudyflowRefusal) { if (!a.idempotent) forget(id); throw e; }
		// StudyFlow answered busy (its planner held the one lock): nothing changed, so there is nothing to read back (S11)
		if (e instanceof StudyflowBusy) {
			if (a.idempotent) {
				enqueueOutbox({ id, action: name, params: wire(params), label: `${name} ${show(params)}` });
				return `StudyFlow was busy (its planner was running), so nothing changed yet: "${name}" is waiting and is sent by itself in a moment. It cannot be done twice: repeating it is harmless. Nothing for the learner to check.`;
			}
			forget(id);
			return `Not done: StudyFlow was busy (its planner was running) and changed nothing. Send it again in a minute.`;
		}
		unclear = isTimeout(e) ? `StudyFlow did not answer within ${Math.round(timeoutMs / 1000)} s` : `the call to StudyFlow failed (${errText(e)})`;
	}

	let checked = "";
	let after: DayRead | null = null;
	if (!reply) {
		// The write's answer was lost: StudyFlow is asked what is true now, never guessed at.
		dropStudyflowCaches();
		let v = await verify(name, params, before, win, raw);
		if (v && v.result.landed === false) {
			// Verifiably not there: sent once more (the check above is what makes this safe), then checked again.
			try { reply = await sendOnce(); } catch (e) {
				if (e instanceof StudyflowRefusal) { forget(id); throw e; }
				v = await verify(name, params, before, win, raw, 2);
			}
			if (reply) checked = `(checked: the first try got no answer, ${unclear}, and read back it had not landed; it was sent once more and StudyFlow confirmed it).`;
		}
		if (!reply) {
			if (!v) {
				if (a.idempotent) {
					enqueueOutbox({ id, action: name, params: wire(params), label: `${name} ${show(params)}` }); // false only when this very intent already waits
					return `StudyFlow could not be reached (${unclear}; reading it back failed too), so "${name}" is waiting and will be sent when it answers. It cannot be done twice: repeating it is harmless. Nothing for the learner to check.`;
				}
				return `Not confirmed: ${unclear}, and StudyFlow could not be read back either (it is not answering right now). Known: the write was sent once; it is not sent again blindly (a repeat of this exact call is checked first). Tell the learner StudyFlow is not answering and check again with a read when it does; do not send them to check.`;
			}
			if (v.result.landed === false) {
				forget(id);
				return `Not done (checked): ${unclear}, so StudyFlow was read back: ${v.result.how}. It was sent once more and still did not land, so nothing changed in StudyFlow. ${changeReport(before, v.after, false)}`;
			}
			if (v.result.landed === null) return `Not confirmed either way: ${unclear}, and reading StudyFlow back could not tell (${v.result.how}). ${changeReport(before, v.after, replans)}`;
			checked = `(checked: ${unclear}, so it was read back: ${v.result.how}).`;
			after = v.after;
			// The item the read-back found is the one this write made: its id makes the write undoable like a confirmed one (F-F-03).
			const found = v.result.landed === true && v.result.id ? v.result.id : undefined;
			reply = { ...(after.epoch ? { dataEpoch: after.epoch } : {}), ...(found && !Object.values(params).includes(found) ? { eventId: found } : {}) };
		}
	}

	// From here on StudyFlow has the write. Nothing below may turn that into a failure: a report that cannot be written is
	// said plainly, never thrown (a thrown error after a landed write made the model send it again: F-C-01).
	const confirmed = reply;
	try {
		noteOwnWrite(confirmed);
		void studyflowToday(false).catch(() => undefined); // re-read in the background; the views refetch on the event
		after ??= await readWindow(win.fromMs, win.toMs, raw).catch(() => null);
		const own = typeof params.title === "string" && /^(create_event|add_task)$/.test(name) ? params.title : undefined;
		const said = `${describeChange(name, confirmed, params)}${checked ? ` ${checked}` : ""} ${changeReport(before, after, replans, own)}`;
		if (!recordUndo) return said;
		return `${said} ${recordUndoFor(cat, a, params, confirmed, chat)}`;
	} catch (e) {
		return `Done: StudyFlow confirmed "${name}". The summary of what it moved could not be written (${errText(e)}); that is not a failure of the write, so it must not be sent again. calendar_range shows the result.`;
	}
}

/** Keeps the inverse of a confirmed write in the undo log and says how to undo (or that it cannot be). Every write is logged
 *  with its chat, also one with no automatic undo, so "undo that" can only mean the newest change made in that chat. */
function recordUndoFor(cat: Catalog, a: SfAction, params: Params, reply: Record<string, unknown>, chat?: string): string {
	const label = describeChange(a.name, reply, params);
	const inv = inverseOf(a.name, params, reply, a.undo, a.params);
	const removal = inv ? null : removalOf(cat, params, reply);
	const at = new Date().toISOString();
	const where = chat ? { chat } : {};
	if (!inv && !removal) {
		const none = a.undo ? `StudyFlow names "${a.undo.via}" as its opposite; do that by hand if asked.` : "StudyFlow gives no opposite for it.";
		pushUndo({ at, label, action: "", params: {}, ...where, none });
		return `This cannot be undone automatically${a.undo ? ` (StudyFlow names "${a.undo.via}" as its opposite; do that by hand if asked)` : ""}.`;
	}
	pushUndo(removal ? { at, label, action: removal.action, params: removal.params, own: true, ...where } : { at, label, action: inv!.action, params: inv!.params, ...where });
	if (removal) return "To undo: remove it in StudyFlow (StudyFlow keeps its deletes to itself).";
	return "To undo: studyflow_undo.";
}

const wordsOf = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
const short = (label: string) => label.replace(/[.\s]+$/, "");

/**
 * Undo of an item the assistant (or the app's relay) created: StudyFlow's delete for exactly the id StudyFlow returned when
 * it created it. This path exists only here; the studyflow tool still refuses every delete.
 */
async function removeOwn(stack: UndoEntry[], index: number): Promise<string> {
	const last = stack[index]!;
	const what = short(last.label);
	const r = await post(last.action, last.params, TIMEOUTS.write).catch((e: unknown) => {
		// StudyFlow keeps its deletes admin-only over HTTP: the entry stays in the log, and the learner deletes it in StudyFlow.
		if (e instanceof StudyflowForbidden) return null;
		throw e;
	});
	if (!r) return `Not undone (${what}): StudyFlow does not let this app delete items. The learner deletes it in StudyFlow.`;
	if (r.status === "preview" || r.requiresConfirmation === true) throw new StudyflowRefusal(`StudyFlow did not remove it: ${String(r.message ?? r.status)}`);
	writeJson(UNDO(), stack.filter((_, i) => i !== index));
	noteOwnWrite(r);
	dropStudyflowCaches();
	void studyflowToday(false).catch(() => undefined);
	return `Undone: ${what}. StudyFlow removed it${typeof r.message === "string" && r.message ? ` ("${r.message}")` : ""}.`;
}

/**
 * "Undo that": the newest change the assistant made in this chat (newest first), never an older one behind it, also when the
 * newest has no automatic undo (F-F-04: "undo that" after a tick reached an earlier creation). Another change is undone only
 * when the learner names it (`which`: words of its title).
 */
export async function undoLast(chat?: string, which?: string): Promise<string> {
	const stack = readJson<UndoEntry[]>(UNDO(), []);
	const order = stack.map((e, i) => ({ e, i })).reverse();
	const want = which ? wordsOf(which) : [];
	const hit = want.length
		? order.find(({ e }) => { const have = new Set(wordsOf(e.label)); return want.every((w) => have.has(w)); })
		: order.find(({ e }) => chat === undefined || e.chat === chat);
	if (!hit) {
		const undoable = order.filter(({ e }) => !e.none).slice(0, 3).map(({ e }) => `"${short(e.label)}"`);
		if (want.length) return `Nothing to undo matches "${which}".${undoable.length ? ` Changes that can be undone: ${undoable.join("; ")}.` : ""}`;
		return `Nothing to undo: the assistant has made no change to StudyFlow in this chat.${undoable.length ? ` Earlier changes made elsewhere (${undoable.join("; ")}) are undone only if the learner names one.` : ""}`;
	}
	const { e: target, i } = hit;
	if (target.none) return `The last change here (${short(target.label)}) cannot be undone automatically: ${target.none} Nothing older is undone in its place.`;
	if (target.own) return removeOwn(stack, i);
	const said = await runAction(target.action, target.params, false);
	writeJson(UNDO(), stack.filter((_, k) => k !== i));
	return `Undone: ${target.label} Now: ${said}`;
}

/** The bridge for the agents; undefined while StudyFlow is not connected, so no agent is offered a tool that cannot work. */
export function studyflowBridge(chat?: string): StudyflowBridge | undefined {
	if (!studyflowSettings().execUrl) return undefined;
	return { catalog: async () => catalogText(await loadCatalog()), run: (action, params) => runAction(action, params, true, chat), undo: (which) => undoLast(chat, which), markDone: (what) => markWorkDone({ what }, chat) };
}

/**
 * The learner says a piece of StudyFlow work is done / handed in / approved: find which open item they mean and mark it
 * through the ordinary write path (update_task, verified, undoable). `taskId` is for the UI, which already knows the item.
 * More than one candidate, or none: nothing is written and the answer is the one short question to ask.
 */
export async function markWorkDone(o: { what?: string; taskId?: string }, chat?: string): Promise<string> {
	const work = (await studyflowToday()).work;
	let item = o.taskId ? work.find((w) => w.taskId === o.taskId) : undefined;
	if (!item) {
		if (o.taskId) throw new Error("That item is no longer open in StudyFlow.");
		const m = matchWork(o.what ?? "", work);
		if (m.kind === "none") return `Nothing open in StudyFlow matches "${o.what ?? ""}". Ask the learner which item they mean${work.length ? `; open items: ${work.slice(0, 6).map((w) => `${w.course} ${w.title}`).join("; ")}` : ""}. Nothing was marked.`;
		if (m.kind === "ask") return `More than one open item fits: ${m.candidates.map((w) => `${w.course} "${w.title}"`).join("; ")}. Ask the learner ONE short question to pick; nothing was marked.`;
		item = m.item;
	}
	const said = await runAction("update_task", { taskId: item.taskId, completed: true }, true, chat);
	return `Marked done: ${item.course} "${item.title}". ${said}`;
}

/** What an agent context gets when StudyFlow is connected: the bridge, and a course rename that goes through StudyFlow (which owns the name). */
export function studyflowWiring(chatId?: string): { studyflow?: StudyflowBridge; renameCourse?: (code: string, name: string) => Promise<string>; lessonDone?: (slug: string, lessonId: string) => string[]; examDate?: (slug: string, date: string) => Promise<unknown> } {
	const studyflow = studyflowBridge(chatId);
	if (!studyflow) return {};
	return {
		studyflow,
		examDate: (slug, date) => relayExamDate(slug, date),
		lessonDone: (slug, lessonId) => relayLessonDone(slug, lessonId, chatId ? chatStore.getChat(chatId) ?? undefined : undefined),
		renameCourse: async (code, name) => {
			// The rename goes through the outbox: it waits there (shown on Today) if StudyFlow does not answer, and goes by itself.
			const folder = listFolders().find((f) => (f.studyflowCode ?? f.studyflowCourse)?.toUpperCase() === code.toUpperCase());
			if (!folder) throw new Error(`No folder here is linked to the StudyFlow course ${code}.`);
			return (await relayCourseRename(folder.slug, name)).message;
		},
	};
}

/**
 * An app-initiated write that must not be lost and must not be sent twice (course-page work, and any other relay that adds
 * something): queued under its intent id, sent now, and kept for studyflow_undo when StudyFlow gives an inverse. When
 * StudyFlow does not take it at once it waits in the outbox (retried, refused ones shown on Today).
 */
export async function relayWrite(action: string, params: Params, o: { id: string; label: string }): Promise<{ status: "sent"; said: string } | { status: "queued"; why: string }> {
	enqueueOutbox({ id: o.id, action, params: wire(params), label: o.label });
	const r = (await flushOutbox()).find((x) => x.id === o.id);
	if (!r) return { status: "queued", why: "It is already on its way to StudyFlow." };
	if (!r.ok) return { status: "queued", why: `StudyFlow has not taken it yet (${r.message.replace(/[.\s]+$/, "")}); it is sent again by itself.` };
	const reply = r.reply ?? {};
	void studyflowToday(false).catch(() => undefined);
	const said = describeChange(action, reply);
	const cat = await loadCatalog().catch(() => null);
	const meta = cat ? find(cat, action) : undefined;
	const inv = inverseOf(action, params, reply, meta?.undo, meta?.params ?? []);
	const removal = inv || !cat ? null : removalOf(cat, params, reply);
	const at = new Date().toISOString();
	if (inv) pushUndo({ at, label: said, action: inv.action, params: inv.params });
	else if (removal) pushUndo({ at, label: said, action: removal.action, params: removal.params, own: true });
	return { status: "sent", said };
}
