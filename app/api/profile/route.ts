import { clearPreference, getProfile, listChats, memoryNotes, preferencePhrases, saveProfile, writeEmptyMemory } from "@/src/server";
import { courseCodeRules } from "@/src/core/course-name";
import { listFolders } from "@/src/store/folders";
import { notesToText } from "@/src/core/memory";
import { TEACHING_KEYS, type TeachingKey } from "@/src/core/preferences";
import { noteForgotten, removedNotes } from "@/src/store/learner-memory";
import { forgetHistory, historyEntries } from "@/src/store/learner-history";
import { removeFact } from "@/src/store/learner-facts";
import { knownView, remembered } from "@/src/server/learner-model";
import { recentEntries } from "@/src/core/learner-memory-extract";

export const dynamic = "force-dynamic";

/** Everything picked up from chats (the long tail), newest first; only the few that fit a chat are ever shown to the teacher. */
const learned = () => [...remembered().facts].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200).map((f) => ({ id: f.id, text: f.text, at: f.at, mine: f.source === "import" }));

const recent = () => recentEntries(historyEntries(), new Date()).map((e) => ({ id: e.chatId, at: e.at, title: e.title, digest: e.digest }));

/** What the app thinks they know, per course and idea (the learner model); never fails the rest of the page. */
const known = () => { try { return knownView(listChats()).courses; } catch { return []; } };

/** { text, notes, preferences, recent, learned, known }: the memory as the text file holds it, as separate notes, the settings the student asked for, what the earlier chats are remembered as, and what the app thinks they know. */
export async function GET() {
	return Response.json({ courses: courseCodeRules(listFolders()), text: getProfile(), notes: memoryNotes(), preferences: preferencePhrases(), recent: recent(), learned: learned(), known: known() });
}

/** { text } or { notes: string[] }: refused with the reason when over the size limit. { clearPreference: key } drops one setting. { forgetRecent: chatId } drops the memory of one earlier chat. */
export async function PUT(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { text?: unknown; notes?: unknown; clearPreference?: unknown; forgetRecent?: unknown; forgetFact?: unknown };
	if (typeof body.clearPreference === "string") {
		if (!(TEACHING_KEYS as readonly string[]).includes(body.clearPreference)) return Response.json({ error: "No such setting." }, { status: 400 });
		clearPreference(body.clearPreference as TeachingKey);
		return Response.json({ ok: true, preferences: preferencePhrases() });
	}
	if (typeof body.forgetFact === "string") {
		const gone = removeFact(body.forgetFact);
		if (gone) noteForgotten([gone]);
		return Response.json({ ok: true, learned: learned() });
	}
	if (typeof body.forgetRecent === "string") {
		forgetHistory(body.forgetRecent);
		return Response.json({ ok: true, recent: recent() });
	}
	const before = memoryNotes();
	const text = Array.isArray(body.notes) ? notesToText(body.notes.filter((n): n is string => typeof n === "string" && n.trim() !== "")) : typeof body.text === "string" ? body.text : "";
	// An emptied memory is allowed from the notes view: the student chose to forget everything.
	if (Array.isArray(body.notes) && !text) {
		writeEmptyMemory();
		noteForgotten(before);
		return Response.json({ ok: true, notes: [] });
	}
	const r = saveProfile(text);
	if (!r.ok) return Response.json({ error: r.reason }, { status: 400 });
	// What the student took out stays out: a later conversation does not write it back.
	noteForgotten(removedNotes(before, memoryNotes()));
	return Response.json({ ...r, notes: memoryNotes() });
}
