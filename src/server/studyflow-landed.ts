/**
 * Did an outbox write whose answer never came actually land? (class C3: never resend a write blind)
 *
 * The outbox (studyflow-outbox.ts) marks an item "uncertain" after a timeout or a cut connection and asks this module before
 * sending it again, with a fresh read of StudyFlow, never from caches:
 *   - StudyFlow dedupes by requestId (its catalog lists it for the action): resending the same id is safe -> "missing".
 *   - the action is idempotent by nature (the bridge's DURABLE set, or the catalog says so) -> "missing".
 *   - log_focus_session on a StudyFlow without requestId: the ledger floor. get_progress (per day and course) must hold at
 *     least what this app already sent for that day and course plus this item's minutes; at or above that floor it landed.
 *   - create_event: the raw calendar window (studyflow-verify.ts) holds the event.
 *   - anything else: "unknown" (the outbox says so and does not resend by itself).
 * A read that fails throws, and the item keeps waiting.
 */
import type { LandedState, QueueItem } from "./studyflow-outbox.ts";
import { loadCatalog } from "./studyflow-actions.ts";
import { landedIn, readWindow, windowOf } from "./studyflow-verify.ts";
import { sentItems, studyflowCall } from "./studyflow.ts";

type Params = Record<string, string | number | boolean>;

const dayStart = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** Does StudyFlow's catalog list requestId for this action (so it dedupes the same id itself)? */
export async function acceptsRequestId(action: string): Promise<boolean> {
	try {
		const cat = await loadCatalog();
		const a = cat.actions.find((x) => x.name === action || x.aliases.includes(action));
		return Boolean(a?.params.includes("requestId"));
	} catch { return false; }
}

/** The pure part of the ledger check: the floor StudyFlow's day-and-course minutes must reach for this item to have landed. */
export function ledgerFloor(sent: readonly { minutes: number; atMs: number; course: string }[], item: { minutes: number; atMs: number; course: string }): number {
	const day = dayStart(item.atMs), course = item.course.toUpperCase();
	return item.minutes + sent.filter((s) => dayStart(s.atMs) === day && s.course.toUpperCase() === course).reduce((n, s) => n + s.minutes, 0);
}

export async function landedState(item: QueueItem): Promise<LandedState> {
	if (await acceptsRequestId(item.action)) return "missing";
	const cat = await loadCatalog().catch(() => null);
	const entry = cat?.actions.find((x) => x.name === item.action);
	if (entry?.idempotent) return "missing";

	if (item.action === "log_focus_session") {
		const minutes = Number(item.params.minutes) || 0;
		const atMs = Number(item.params.atMs) || Date.parse(item.at);
		const course = String(item.params.course ?? "");
		if (!(minutes > 0) || !course) return "unknown";
		const sent = sentItems()
			.filter((s) => s.action === "log_focus_session" && s.id !== item.id)
			.map((s) => ({ minutes: Number(s.params.minutes) || 0, atMs: Number(s.params.atMs) || Date.parse(s.at), course: String(s.params.course ?? "") }));
		const floor = ledgerFloor(sent, { minutes, atMs, course });
		const r = await studyflowCall("get_progress", { days: 7 }, 60_000).catch((e) => { if (/unknown action|not allowed|forbidden|unauthori[sz]ed/i.test(e instanceof Error ? e.message : String(e))) return {} as Record<string, unknown>; throw e; }); // a StudyFlow that cannot answer cannot say: "unknown", never resent blind
		if (!Array.isArray(r.days)) return "unknown";
		const days = r.days as Record<string, unknown>[];
		const row = days.find((d) => dayStart(Number(d.dayMs)) === dayStart(atMs));
		const by = row?.byCourse && typeof row.byCourse === "object" ? (row.byCourse as Record<string, unknown>) : null;
		const key = by ? Object.keys(by).find((k) => k.toUpperCase() === course.toUpperCase()) : undefined;
		if (!key) return "missing";
		return (Number(by![key]) || 0) >= floor ? "landed" : "missing";
	}

	if (item.action === "create_event") {
		const win = windowOf(item.action, item.params as Params, false);
		const raw = Boolean(cat?.actions.some((x) => x.name === "inspect_calendar_events"));
		const read = await readWindow(win.fromMs, win.toMs, raw);
		const r = landedIn(item.action, item.params as Params, null, read);
		return r.landed === true ? "landed" : r.landed === false ? "missing" : "unknown";
	}
	return "unknown";
}
