/**
 * Gathers what the Saved page shows (wording in src/core/saved-view.ts): every write to StudyFlow with its state, what was last
 * read from StudyFlow and when, the notes kept about the learner, and what lives only on this computer. Reads only: no call to
 * StudyFlow is made here, so the page opens at once and can never change anything.
 */
import { courseNamer, shownCourseName } from "../core/course-name.ts";
import { folderRole } from "../core/folder-role.ts";
import { courseReadLine, orderUpdates, savedWhat, type SavedUpdate, type SavedView } from "../core/saved-view.ts";
import { listFolders } from "../store/folders.ts";
import { memoryNotes } from "../store/learner-memory.ts";
import { remembered } from "./learner-model.ts";
import { listDocs } from "../store/library.ts";
import { stores } from "./stores.ts";
import { courseReceipts } from "./material/receipt.ts";
import { readArrivals } from "../store/arrivals.ts";
import { courseFolderMap, deadUpdates, outboxItems, sentItems, studyflowNotAnswering, studyflowQuick, studyflowSettings } from "./studyflow.ts";
import { studyflowFactsKept } from "./course-facts.ts";
import { deadSyncs, syncOutbox } from "./studyflow-sync.ts";

/** How many saved writes the page lists; older ones are counted. */
export const SAVED_SHOWN = 12;

type Raw = { id: string; action: string; label?: string; params: Record<string, unknown>; group?: string; at: string; admin?: boolean };

export function savedView(now: Date = new Date()): SavedView {
	const folders = listFolders();
	// A queued "stop the timer" is housekeeping, never something the learner saved.
	const mine = <T extends { action: string }>(xs: readonly T[]) => xs.filter((x) => x.action !== "study_now_clear");
	const waitingOut = mine(outboxItems()), deadOut = mine(deadUpdates()), sent = mine(sentItems() as (Raw & { sentAt?: string })[]);
	const waitingSync = syncOutbox().items(), deadSync = deadSyncs();
	const codeOf = (x: Raw): string | undefined => [x.params?.course, x.params?.courseId, x.params?.courseCode].find((c): c is string => typeof c === "string" && c !== "");
	const everything: Raw[] = [...waitingOut, ...deadOut, ...sent, ...waitingSync, ...deadSync];
	// An item that names no course takes its group's (a session's tick names none; its minutes do).
	const byGroup = new Map<string, string>();
	for (const x of everything) { const c = codeOf(x); if (c && x.group) byGroup.set(x.group, c); }
	const fullCode = (x: Raw) => codeOf(x) ?? (x.group ? byGroup.get(x.group) : undefined);
	const nameOf = courseNamer(folders, courseFolderMap([...new Set(everything.map(fullCode).filter((c): c is string => Boolean(c)))]));
	const row = (x: Raw, queue: SavedUpdate["queue"], state: SavedUpdate["state"], at: string, why?: string): SavedUpdate => {
		const code = fullCode(x);
		return { id: x.id, queue, state, what: savedWhat(x), at, ...(code ? { course: nameOf(code) } : {}), ...(why ? { why } : {}) };
	};
	const saved = sent.map((x) => row(x, "outbox", "saved", x.sentAt ?? x.at)).sort((a, b) => b.at.localeCompare(a.at));
	const updates = orderUpdates([
		...deadOut.map((x) => row(x, "outbox", "failed", x.at, x.reason)),
		...deadSync.map((x) => row(x, "sync", "failed", x.at, x.reason)),
		...waitingOut.map((x) => row(x, "outbox", "waiting", x.at)),
		...waitingSync.map((x) => row(x, "sync", "waiting", x.at)),
		...saved.slice(0, SAVED_SHOWN),
	]);

	const quick = studyflowQuick(now).value;
	const fmtDay = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
	const courses = folders.filter((f) => folderRole(f) === "course" && (f.studyflowCode ?? f.studyflowCourse)).map((f) => {
		const kept = studyflowFactsKept(f.slug);
		const r = kept?.value.reading;
		return {
			slug: f.slug, name: shownCourseName(f),
			line: kept ? courseReadLine({ link: kept.value.link, passed: r?.passed?.length ?? 0, total: r?.partsTotal ?? 0, ...(r?.aim ? { aimMs: r.aim.ms, resit: r.aim.resit } : {}) }, fmtDay) : "Not read yet.",
			...(kept ? { readAt: new Date(kept.at).toISOString() } : {}),
		};
	});
	const notes = memoryNotes();
	return {
		studyflow: {
			connected: Boolean(studyflowSettings().execUrl), ...(quick?.fetchedAt ? { readAt: quick.fetchedAt } : {}),
			notAnswering: Boolean(studyflowNotAnswering()), blocks: quick?.blocks.length ?? 0, tasks: quick?.work.length ?? 0,
		},
		updates, moreSaved: Math.max(0, saved.length - SAVED_SHOWN),
		courses,
		memory: { notes: notes.slice(0, 5), noteCount: notes.length, learnedCount: remembered().facts.length },
		local: { chats: stores.chatStore.listChats().length, files: listDocs().filter((d) => d.kind !== "note").length },
		material: [...new Set(readArrivals().map((a) => a.folder))].flatMap((slug) => {
			const f = folders.find((x) => x.slug === slug);
			const r = f ? courseReceipts(slug, 1)[0] : undefined;
			return f && r ? [{ slug, name: shownCourseName(f), at: r.at, line: r.lines[0] ?? "", next: r.next.text, working: r.next.kind === "working" }] : [];
		}).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8),
	};
}
