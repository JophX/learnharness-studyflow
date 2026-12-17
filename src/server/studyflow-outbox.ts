/**
 * The one durable queue every app -> StudyFlow write goes through (docs/STUDYFLOW_SEAMS.md 3.1). It knows nothing about
 * StudyFlow itself: the sender, the refusal test and the "StudyFlow does not take it yet" test are given to it, so the minutes outbox
 * (studyflow.ts) and the harness_sync queue (studyflow-sync.ts) are the same mechanism with different senders.
 *
 *   - Idempotency: an item's id is its intent. The same id is never queued twice, and an id already sent is remembered
 *     (the done file), so a repeat of the same intent changes nothing.
 *   - Ordering per group, never head-of-line: items of one group (one study session, one course) are sent in order and a
 *     failing head holds only its own group. Items without a group are independent.
 *   - Terminal vs transient: a refusal (StudyFlow answered "error") is retried a few times, then dead-lettered and shown;
 *     a network failure is retried with backoff for a long time, then dead-lettered too. A dead item never blocks anything.
 *   - Backoff is real and per item: an item that failed is not tried again before its own nextAt, whoever calls flush
 *     (only force:true, a learner pressing "send now", skips it). Nothing is retried a second apart.
 *   - An attempt whose answer never came (timeout, cut connection) may have landed. Such an item is marked uncertain; before it
 *     is sent again, `verify` asks StudyFlow with a fresh read whether it landed (landed: done; missing: send; unknown:
 *     dead-lettered with an honest reason, never resent blind), and it waits `settleMs` first so a slow write can finish.
 *   - A "forbidden" answer (StudyFlow's deployed version does not take the call yet) is not a refusal: the item waits with
 *     backoff, no try counted, and goes by itself once StudyFlow takes it. Items parked as dead for exactly that reason by
 *     an earlier version (the owner-key era) are put back in the queue once, on the first flush.
 *   - A damaged queue file is quarantined (kept beside it, renamed) and reported as a dead item, never silently emptied.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export interface QueueItem {
	/** The intent's id: the same id is queued and sent once. */
	id: string;
	/** The StudyFlow catalog action. */
	action: string;
	params: Record<string, unknown>;
	/** Plain words for the learner ("45 min on Matris"). */
	label: string;
	at: string;
	/** Failed attempts so far (network or refusal). */
	tries: number;
	/** Of those, how many StudyFlow itself refused. */
	refusals?: number;
	lastError?: string;
	/** Not before this time (ms) on a timer-driven flush (backoff after a network failure). */
	nextAt?: number;
	/** Items of one group are sent in order; absent: the item is its own group. */
	group?: string;
	/** The relay kind (studyflow-relay.ts) this write belongs to. */
	kind?: string;
	/** "post" for StudyFlow's doPost actions; default a GET. */
	method?: "get" | "post";
	/** Legacy (owner-key era): such items are POSTs. StudyFlow no longer asks this app for a key. */
	admin?: boolean;
	/** An earlier attempt got no answer, so it may have landed: verify before sending again. */
	uncertain?: boolean;
}

export type LandedState = "landed" | "missing" | "unknown";

export interface DeadItem extends QueueItem {
	deadAt: string;
	/** Why it stopped being retried, in plain words. */
	reason: string;
}

export interface FlushResult {
	id: string;
	action: string;
	ok: boolean;
	message: string;
	/** The item was dead-lettered by this attempt. */
	dead?: boolean;
	reply?: Record<string, unknown>;
}

export interface QueueOptions {
	file: string;
	deadFile: string;
	/** Accepted calls are appended here with StudyFlow's reply. */
	sentFile: string;
	/** The ids already sent (bounded). */
	doneFile: string;
	send: (item: QueueItem) => Promise<Record<string, unknown>>;
	/** StudyFlow itself refused (as opposed to not being reached). */
	isRefusal: (e: unknown) => boolean;
	/** StudyFlow answered "forbidden" (its deployed version does not take this call yet): wait, count nothing, try again later. */
	holdOff?: (error: unknown) => boolean;
	/** A dead item that should be back in the queue (parked by a cause that is gone). Checked once, on the first flush of this queue. */
	revive?: (item: DeadItem) => boolean;
	/** Nothing is sent while this says so (the sync pause switch). */
	paused?: () => boolean;
	/** Nothing is sent without a connection. */
	connected?: () => boolean;
	/** Did an earlier unanswered attempt land? Throws when StudyFlow cannot be asked (the item keeps waiting). */
	verify?: (item: QueueItem) => Promise<LandedState>;
	/** The request certainly never left (refused connection, unknown host): the failure is not uncertain. */
	notSent?: (e: unknown) => boolean;
	/** How long an uncertain item waits before it is checked, so a slow write can land first (default 2 min). */
	settleMs?: number;
	afterSend?: (item: QueueItem, reply: Record<string, unknown>) => void;
	/** After a flush that did anything. */
	afterFlush?: (results: FlushResult[]) => void;
	maxRefusals?: number;
	maxTries?: number;
	now?: () => number;
}

export const MAX_REFUSALS = 3;
export const MAX_TRIES = 300;
const KEEP_DONE = 1000;
/** How long a "forbidden" item waits before StudyFlow is asked again (the deploy may land any minute). */
export const HOLD_OFF_MS = 5 * 60_000;
const KEEP_DEAD = 200;

function writeJson(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
	fs.renameSync(tmp, file);
}

/** Backoff after a network failure: 30 s, 1, 2, 4 ... minutes, at most 30 minutes. */
export function backoffMs(tries: number): number {
	return Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, tries - 1));
}

export interface Queue {
	items(): QueueItem[];
	dead(): DeadItem[];
	enqueue(item: Omit<QueueItem, "at" | "tries"> & { at?: string }): boolean;
	/** Every flush respects each item's own backoff (nextAt); `force` (a learner's "send now") skips it. `due` is kept for callers and means the same as the default. */
	flush(opts?: { due?: boolean; force?: boolean }): Promise<FlushResult[]>;
	/** Take queued items out (a clear that a newer set replaced); returns how many. */
	discard(match: (x: QueueItem) => boolean): number;
	/** A dead item goes back in the queue (the learner pressed "Try again"). */
	retryDead(id: string): boolean;
	/** A dead item is let go (the learner pressed "Drop"). */
	dropDead(id: string): boolean;
	/** Was this intent already sent? */
	wasSent(id: string): boolean;
}

export function createQueue(o: QueueOptions): Queue {
	const now = o.now ?? Date.now;
	const maxRefusals = o.maxRefusals ?? MAX_REFUSALS;
	const maxTries = o.maxTries ?? MAX_TRIES;
	const settleMs = o.settleMs ?? 120_000;

	const readList = <T>(file: string, what: string): T[] => {
		let text: string;
		try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
		if (!text.trim()) return [];
		try {
			const v = JSON.parse(text) as unknown;
			if (Array.isArray(v)) return v as T[];
			throw new Error("not a list");
		} catch (e) {
			// Never emptied silently: the damaged file is kept beside the queue and reported as a dead item.
			const keep = `${file}.corrupt-${now()}`;
			try { fs.renameSync(file, keep); } catch { /* still reported below */ }
			if (file !== o.deadFile) {
				const dead = readList<DeadItem>(o.deadFile, "dead");
				const at = new Date(now()).toISOString();
				dead.push({ id: `corrupt-${now()}`, action: "(unreadable)", params: { file: path.basename(keep) }, label: `Some ${what} updates could not be read`, at, tries: 0, deadAt: at, reason: `The file holding them was damaged. It is kept as ${path.basename(keep)}; nothing was thrown away.` });
				writeJson(o.deadFile, dead.slice(-KEEP_DEAD));
			}
			void e;
			return [];
		}
	};
	const items = () => readList<QueueItem>(o.file, "waiting");
	const dead = () => readList<DeadItem>(o.deadFile, "dead");
	const done = (): string[] => { try { const v = JSON.parse(fs.readFileSync(o.doneFile, "utf8")) as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; } };
	const markDone = (id: string) => writeJson(o.doneFile, [...done().filter((x) => x !== id), id].slice(-KEEP_DONE));
	const groupOf = (x: QueueItem) => x.group ?? `#${x.id}`;
	const update = (id: string, patch: (x: QueueItem) => QueueItem) => writeJson(o.file, items().map((x) => (x.id === id ? patch(x) : x)));
	const remove = (id: string) => writeJson(o.file, items().filter((x) => x.id !== id));
	const toDead = (item: QueueItem, reason: string) => {
		remove(item.id);
		writeJson(o.deadFile, [...dead().filter((x) => x.id !== item.id), { ...item, deadAt: new Date(now()).toISOString(), reason }].slice(-KEEP_DEAD));
	};

	const retryDead = (id: string): boolean => {
		const d = dead().find((x) => x.id === id);
		if (!d) return false;
		writeJson(o.deadFile, dead().filter((x) => x.id !== id));
		if (d.action === "(unreadable)") return true;
		const { deadAt: _a, reason: _r, nextAt: _n, uncertain: _u, ...item } = d as DeadItem & { waiting?: string };
		delete (item as { waiting?: string }).waiting;
		writeJson(o.file, [...items().filter((x) => x.id !== id), { ...item, tries: 0, refusals: 0 }]);
		return true;
	};

	let flushing: Promise<FlushResult[]> | null = null;
	let revived = false;
	const reviveDead = () => {
		revived = true;
		if (!o.revive) return;
		for (const d of dead()) if (d.action !== "(unreadable)" && o.revive(d)) retryDead(d.id);
		// Items left waiting for a key by the owner-key era carry a flag that no longer means anything.
		const legacy = items().filter((x) => (x as { waiting?: string }).waiting);
		if (legacy.length) writeJson(o.file, items().map((x) => { const { waiting: _w, ...rest } = x as QueueItem & { waiting?: string }; return rest; }));
	};

	const run = async (force: boolean): Promise<FlushResult[]> => {
		const results: FlushResult[] = [];
		if (o.paused?.() || (o.connected && !o.connected())) return results;
		if (!revived) reviveDead();
		const blocked = new Set<string>();
		const attempted = new Set<string>();
		for (;;) {
			const box = items();
			const heads = new Map<string, QueueItem>();
			for (const x of box) if (!heads.has(groupOf(x))) heads.set(groupOf(x), x);
			const item = [...heads.values()].find((x) => !blocked.has(groupOf(x)) && !attempted.has(x.id));
			if (!item) break;
			attempted.add(item.id);
			if (!force && item.nextAt && item.nextAt > now()) { blocked.add(groupOf(item)); continue; }
			let verifyThrew = false;
			try {
				let reply: Record<string, unknown>;
				let landed = false;
				if (item.uncertain && o.verify) {
					let v: LandedState;
					try { v = await o.verify(item); } catch (e) { verifyThrew = true; throw e; }
					if (v === "unknown") {
						toDead(item, "An earlier try got no answer and StudyFlow cannot say whether it landed. It was not sent again, so nothing is doubled; press Try again if it is missing.");
						results.push({ id: item.id, action: item.action, ok: false, message: "Not sure whether it landed", dead: true });
						blocked.delete(groupOf(item));
						continue;
					}
					landed = v === "landed";
				}
				reply = landed ? { status: "success", message: "It was already in StudyFlow." } : await o.send(item);
				fs.mkdirSync(path.dirname(o.sentFile), { recursive: true });
				fs.appendFileSync(o.sentFile, JSON.stringify({ ...item, sentAt: new Date(now()).toISOString(), reply: { status: reply.status ?? null, message: reply.message ?? null } }) + "\n");
				remove(item.id);
				markDone(item.id);
				try { o.afterSend?.(item, reply); } catch { /* a hook never loses a sent item */ }
				results.push({ id: item.id, action: item.action, ok: true, message: String(reply.message ?? "Recorded in StudyFlow."), reply });
			} catch (e) {
				const message = e instanceof Error ? e.message : String(e);
				blocked.add(groupOf(item));
				if (!verifyThrew && o.holdOff?.(e)) {
					// Not a refusal and not a lost answer: StudyFlow said no for now. No try counted; it is asked again later.
					update(item.id, (x) => ({ ...x, lastError: message, nextAt: now() + HOLD_OFF_MS, uncertain: undefined }));
					results.push({ id: item.id, action: item.action, ok: false, message });
					continue;
				}
				// A failed check says nothing about the item: it keeps waiting and no refusal is counted against it.
				const refused = verifyThrew ? false : o.isRefusal(e);
				const unsure = verifyThrew ? item.uncertain === true : !refused && !(o.notSent?.(e) ?? false);
				const tries = item.tries + 1;
				const refusals = (item.refusals ?? 0) + (refused ? 1 : 0);
				if (refusals >= maxRefusals || tries >= maxTries) {
					toDead({ ...item, tries, refusals, lastError: message }, refused ? `StudyFlow refused it ${refusals} times: ${message}` : `StudyFlow could not be reached after ${tries} tries: ${message}`);
					blocked.delete(groupOf(item)); // a dead head no longer holds its group back
					results.push({ id: item.id, action: item.action, ok: false, message, dead: true });
					continue;
				}
				update(item.id, (x) => {
					const rest = x;
					const wait = unsure && o.verify ? Math.max(backoffMs(tries), settleMs) : backoffMs(tries);
					return { ...rest, tries, refusals, lastError: message, nextAt: now() + wait, ...(unsure ? { uncertain: true } : { uncertain: undefined }) };
				});
				results.push({ id: item.id, action: item.action, ok: false, message });
			}
		}
		if (results.length) try { o.afterFlush?.(results); } catch { /* the results stand */ }
		return results;
	};

	return {
		items,
		dead,
		wasSent: (id) => done().includes(id),
		enqueue(item) {
			if (items().some((x) => x.id === item.id) || dead().some((x) => x.id === item.id) || done().includes(item.id)) return false;
			writeJson(o.file, [...items(), { ...item, at: item.at ?? new Date(now()).toISOString(), tries: 0 }]);
			return true;
		},
		flush(opts = {}) {
			if (flushing) return flushing;
			// Cleared after the run settles, never inside it (a run with nothing to await would clear the slot before it is set).
			const p = run(Boolean(opts.force));
			flushing = p;
			void p.finally(() => { if (flushing === p) flushing = null; }).catch(() => undefined);
			return p;
		},
		retryDead,
		discard(match) {
			const all = items();
			const keep = all.filter((x) => !match(x));
			if (keep.length !== all.length) writeJson(o.file, keep);
			return all.length - keep.length;
		},
		dropDead(id) {
			const before = dead();
			if (!before.some((x) => x.id === id)) return false;
			writeJson(o.deadFile, before.filter((x) => x.id !== id));
			return true;
		},
	};
}
