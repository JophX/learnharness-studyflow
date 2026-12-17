/**
 * Dates and work found on a pasted course page go INTO STUDYFLOW (rule 45: StudyFlow owns work and dates), never kept here as dates.
 * The walk reads StudyFlow's existing work and exams for the course first and skips what is already there (StudyFlow
 * already syncs the course's calendar feed, so most dates match); the rest is added through the general bridge
 * (relayWrite: the relay outbox, idempotent per item, retried and shown when refused; recorded for studyflow_undo when StudyFlow
 * gives an inverse).
 */
import { getFolder } from "../../store/folders.ts";
import { ensureStudyflowCourse, localDay, studyflowSettings, studyflowToday } from "../studyflow.ts";
import { createHash } from "node:crypto";
import { relayWrite } from "../studyflow-actions.ts";

export interface FoundWork { what: string; date: string; kind: "exam" | "deadline"; quote: string }
export interface PushResult { what: string; date: string; status: "added" | "queued" | "already-there" | "skipped" | "failed"; note?: string }
export interface StudyflowSide {
	/** The course's existing work, exams and dated blocks in StudyFlow. */
	existing(code: string): Promise<{ title: string; date: string; kind: "exam" | "deadline" }[]>;
	/** What StudyFlow said, or `queued` when it has not taken it yet (it waits in the outbox and is sent by itself). */
	add(code: string, item: FoundWork): Promise<string | { queued: string }>;
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The same piece of work: same day and the titles agree, or two exams on one day (an exam is one thing however it is named). */
export function sameWork(a: { title: string; date: string; kind: string }, b: { title: string; date: string; kind: string }): boolean {
	if (a.date !== b.date) return false;
	if (a.kind === "exam" && b.kind === "exam") return true;
	const x = norm(a.title), y = norm(b.title);
	if (!x || !y) return false;
	return x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x)));
}

/** The year a source states for an item (the latest year its quote names), or -1. */
const yearOf = (i: FoundWork): number => Math.max(-1, ...[...i.quote.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1])));

/**
 * Two sources give one item different dates (this year's slides and last year's): the newest source wins, the other is
 * kept out and says so in one line (F-C-07). Newest: the later year its quote states; on a tie, the page read later.
 */
export function newestSources(items: readonly FoundWork[]): { keep: FoundWork[]; dropped: PushResult[] } {
	const sameItem = (a: FoundWork, b: FoundWork) => a.kind === b.kind && a.date !== b.date && sameWork({ title: a.what, date: "", kind: "deadline" }, { title: b.what, date: "", kind: "deadline" });
	const keep: FoundWork[] = [];
	const dropped: PushResult[] = [];
	items.forEach((item, i) => {
		const rivals = items.map((x, j) => ({ x, j })).filter(({ x, j }) => j !== i && sameItem(item, x));
		const beats = (r: { x: FoundWork; j: number }) => yearOf(r.x) > yearOf(item) || (yearOf(r.x) === yearOf(item) && r.j > i);
		const winner = rivals.filter(beats).sort((a, b) => yearOf(b.x) - yearOf(a.x) || b.j - a.j)[0];
		if (winner) dropped.push({ what: item.what, date: item.date, status: "skipped", note: `sources disagree: a newer one gives ${winner.x.date}, so ${winner.x.date} was used` });
		else keep.push(item);
	});
	return { keep, dropped };
}

export function realSide(): StudyflowSide {
	return {
		async existing(code) {
			const t = await studyflowToday(true);
			if (!t.ok) throw new Error(t.error ?? "StudyFlow could not be read.");
			const c = code.toUpperCase();
			const out: { title: string; date: string; kind: "exam" | "deadline" }[] = [];
			for (const w of t.work) if (w.course.toUpperCase() === c && w.dueAtMs) out.push({ title: w.title, date: localDay(new Date(w.dueAtMs)), kind: w.kind === "exam" ? "exam" : "deadline" });
			for (const b of [...t.exams, ...t.blocks]) if (b.course.toUpperCase() === c && (b.kind === "exam" || b.kind === "deadline")) out.push({ title: b.title, date: localDay(new Date(b.startMs)), kind: b.kind === "exam" ? "exam" : "deadline" });
			return out;
		},
		// Through the relay outbox (registry row "tasks"): one intent id per course, title and date, so a repeat never adds it twice,
		// a StudyFlow that does not answer gets it later, and studyflow_undo can take it back.
		add: async (code, item) => {
			const id = `work-${code}-${createHash("sha1").update(`${norm(item.what)}|${item.date}|${item.kind}`).digest("hex").slice(0, 12)}`;
			const r = await relayWrite("add_task", { title: item.what, course: code, due: item.date, ...(item.kind === "exam" ? { kind: "exam" } : {}) }, { id, label: `${item.what} (${item.date})` });
			return r.status === "sent" ? r.said : { queued: r.why };
		},
	};
}

/** Sends the found work to StudyFlow once each. Never throws: a failure is recorded on its item, and the page text stays in the folder either way. */
export async function pushWork(folder: string, items: readonly FoundWork[], side: StudyflowSide = realSide(), today = localDay(new Date())): Promise<PushResult[]> {
	const datedAll = items.filter((i) => /^\d{4}-\d{2}-\d{2}$/.test(i.date));
	const { keep: dated, dropped: conflicts } = newestSources(datedAll);
	const undated = [...items.filter((i) => !datedAll.includes(i)).map((i): PushResult => ({ what: i.what, date: i.date, status: "skipped", note: "no clear date" })), ...conflicts];
	if (!dated.length) return undated;
	if (!studyflowSettings().execUrl) return [...undated, ...dated.map((i): PushResult => ({ what: i.what, date: i.date, status: "skipped", note: "StudyFlow is not connected" }))];
	let code: string | undefined;
	let have: Awaited<ReturnType<StudyflowSide["existing"]>>;
	try {
		code = (await ensureStudyflowCourse(folder)).code ?? getFolder(folder)?.studyflowCode;
		if (!code) throw new Error("this folder has no StudyFlow course");
		have = await side.existing(code);
	} catch (e) {
		const note = e instanceof Error ? e.message : String(e);
		return [...undated, ...dated.map((i): PushResult => ({ what: i.what, date: i.date, status: "failed", note }))];
	}
	const out: PushResult[] = [...undated];
	for (const i of dated) {
		if (i.date < today) { out.push({ what: i.what, date: i.date, status: "skipped", note: "already past" }); continue; }
		const probe = { title: i.what, date: i.date, kind: i.kind };
		if (have.some((h) => sameWork(probe, h))) { out.push({ what: i.what, date: i.date, status: "already-there" }); continue; }
		try {
			const note = await side.add(code, i);
			have.push(probe);
			out.push(typeof note === "string" ? { what: i.what, date: i.date, status: "added", note } : { what: i.what, date: i.date, status: "queued", note: note.queued });
		} catch (e) {
			out.push({ what: i.what, date: i.date, status: "failed", note: e instanceof Error ? e.message : String(e) });
		}
	}
	return out;
}
