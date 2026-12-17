/**
 * The IO side of the context pack (DESIGN 9.4): reads the concept graph and the notes file and hands the pure
 * builder (src/core/context-pack.ts) its input. Nothing here decides what is relevant.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { buildContextPack, type Pack, type PackConcept, type PackNote, type PackPurpose } from "../core/context-pack.ts";
import type { ConceptSummary } from "../core/contracts/chat.ts";
import { conceptList, noteVerdicts } from "./concepts.ts";
import type { FolderSummary } from "../core/contracts.ts";
import { findCourseFolder, getFolder, isCourseFolder, listFolders } from "./folders.ts";

/** The newest notes only: older ones have decayed to nothing in the score anyway. */
const MAX_NOTE_LINES = 5000;

/**
 * The course a note is about: its `course` (mind_note's, a course another than the chat's, resolved as mind_note does), else a
 * topic that IS a course's slug, title, name or code (exact only: "Computer Graphics" is CG, "background" is no course).
 */
function noteCourse(n: { course?: unknown; topic?: unknown }, folders: readonly FolderSummary[]): string | undefined {
	if (typeof n.course === "string" && n.course.trim()) return findCourseFolder(n.course)?.slug;
	const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	const t = typeof n.topic === "string" ? key(n.topic) : "";
	if (!t) return undefined;
	return folders.find((f) => [f.slug, f.title, f.name, f.studyflowCode, f.studyflowCourse].some((x) => typeof x === "string" && x && key(x) === t))?.slug;
}

export function packNotes(): PackNote[] {
	const file = path.join(PATHS.data, "mind", "notes.jsonl");
	if (!fs.existsSync(file)) return [];
	const folders = listFolders().filter(isCourseFolder);
	return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-MAX_NOTE_LINES).flatMap((line) => {
		try {
			const n = JSON.parse(line);
			if (typeof n?.said !== "string" || typeof n.kind !== "string" || n.kind === "feedback") return [];
			const course = noteCourse(n, folders);
			const base = { kind: n.kind, said: n.said, ...(n.means ? { means: String(n.means) } : {}), ...(n.topic ? { topic: String(n.topic) } : {}), ...(course ? { course } : {}), ...(n.at ? { at: String(n.at) } : {}) };
			// One note per verdict, so a concept called shaky is never carried by a "solid" note about its neighbours.
			const groups = new Map<string, string[]>();
			for (const [name, held] of noteVerdicts(n)) groups.set(held ?? "", [...(groups.get(held ?? "") ?? []), name]);
			if (!groups.size) return [{ ...base, concepts: [] } as PackNote];
			return [...groups].map(([held, concepts]) => ({ ...base, concepts, ...(held ? { held } : {}) }) as PackNote);
		} catch { return []; }
	});
}

/** The concepts as the learner model's index has them (server/learner-model.ts conceptIndex): state and level are the model's. */
export function packConcepts(index: ReadonlyMap<string, ConceptSummary>): PackConcept[] {
	return [...index.values()].map((c) => ({
		name: c.name,
		state: c.state,
		...(c.known ? { level: c.known.level, why: c.known.why } : {}),
		...(c.folders ? { folders: c.folders } : {}),
		links: c.links.map((l) => ({ other: l.other, how: l.how, ...(l.type ? { type: l.type } : {}), ...(l.role ? { role: l.role } : {}), ...(l.source ? { source: l.source } : {}), ...(l.strength !== undefined ? { strength: l.strength } : {}) })),
		...(c.review ? { review: { due: c.review.due, lapses: c.review.lapses } } : {}),
		...(c.lastSeen ? { lastSeen: c.lastSeen } : {}),
	}));
}

/** The concepts a session is about: its lesson's and the ones it was tagged with. */
export function sessionConcepts(record: { folder?: string; lesson?: string; concepts?: string[] }): string[] {
	const lesson = record.folder && record.lesson ? getFolder(record.folder)?.lessons.find((l) => l.id === record.lesson) : undefined;
	return conceptList([...(lesson?.concepts ?? []), ...(record.concepts ?? [])]);
}

export interface PackExtras { brief?: string; agenda?: string; issues?: { text: string; unit: string; at?: string }[]; lastTime?: string; budget?: number; now?: Date }

/** The pack for one session, over the learner model's concept index. `concepts` overrides the session's own (mind_search). */
/** The A/B switch (E12): LH_BRIDGE_SCORER=distance restores the older scorer. */
export function bridgeScorerSetting(): "ppr" | "distance" {
	return process.env.LH_BRIDGE_SCORER === "distance" ? "distance" : "ppr";
}

export function packForSession(record: { title?: string; folder?: string; lesson?: string; concepts?: string[] }, index: ReadonlyMap<string, ConceptSummary>, purpose: PackPurpose, extras: PackExtras & { concepts?: string[] } = {}): Pack {
	const lesson = record.folder && record.lesson ? getFolder(record.folder)?.lessons.find((l) => l.id === record.lesson) : undefined;
	return buildContextPack({
		purpose,
		now: extras.now ?? new Date(),
		session: {
			concepts: extras.concepts ?? sessionConcepts(record),
			...(record.folder ? { folder: record.folder } : {}),
			query: [record.title, lesson?.title].filter(Boolean).join(". "),
		},
		concepts: packConcepts(index),
		notes: packNotes(),
		folderTitles: Object.fromEntries(listFolders().map((f) => [f.slug, f.title])),
		// The A/B switch (E12): LH_BRIDGE_SCORER=distance restores the older scorer.
		bridgeScorer: bridgeScorerSetting(),
		...(extras.brief ? { brief: extras.brief } : {}),
		...(extras.agenda ? { agenda: extras.agenda } : {}),
		...(extras.issues?.length ? { issues: extras.issues } : {}),
		...(extras.lastTime ? { lastTime: extras.lastTime } : {}),
		...(extras.budget ? { budget: extras.budget } : {}),
	});
}

/** One line per session pack, so the PPR / distance A/B can be read from real use (review/pack-log.jsonl). */
export function logPack(line: { at: string; chatId: string; purpose: string; scorer: "ppr" | "distance"; bridges: number; tokens: number }): void {
	const file = path.join(PATHS.data, "review", "pack-log.jsonl");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, JSON.stringify(line) + "\n");
}
