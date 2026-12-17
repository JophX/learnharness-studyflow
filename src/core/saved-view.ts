/**
 * "Saved": what the app has kept and where it went, in the learner's words (11 Nov: "I don't have any buttons to check what is
 * being saved"). Pure wording and ordering; src/server/saved.ts gathers the facts and app/saved shows them.
 *
 * Nothing here may show an internal word: no action names, ids, queue names or raw error text.
 */

/** One thing the app sent, or is sending, to StudyFlow. */
export interface SavedUpdate {
	id: string;
	queue: "outbox" | "sync";
	/** saved: StudyFlow has it. waiting: on its way, sent again by itself. failed: StudyFlow did not take it; the learner chooses. */
	state: "saved" | "waiting" | "failed";
	/** What it is: "1 h 21 min studied", "Lesson summary". */
	what: string;
	/** The course it belongs to, by the name the learner reads. */
	course?: string;
	/** When it was saved (saved) or first written (everything else), ISO. */
	at: string;
	/** StudyFlow's own reason, for a failed one only. */
	why?: string;
}

export interface SavedCourseRead { slug: string; name: string; line: string; readAt?: string }

export interface SavedView {
	studyflow: { connected: boolean; readAt?: string; notAnswering: boolean; blocks: number; tasks: number };
	updates: SavedUpdate[];
	/** Saved ones beyond those listed. */
	moreSaved: number;
	courses: SavedCourseRead[];
	memory: { notes: string[]; noteCount: number; learnedCount: number };
	local: { chats: number; files: number };
	/** What became of the material that came into each course, newest first: the receipt's first line and its next step. */
	material: { slug: string; name: string; at: string; line: string; next: string; working: boolean }[];
}

/** Minutes as a person says them: "9 min", "1 h", "1 h 21 min". */
export function sayMinutes(minutes: number): string {
	const m = Math.max(1, Math.round(minutes));
	if (m < 60) return `${m} min`;
	return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
}

/** What one write is, in plain words. `label` is the writer's own line; it is used only when it is not an internal one. */
export function savedWhat(item: { action: string; label?: string; params?: Record<string, unknown> }): string {
	const p = item.params ?? {};
	const label = (item.label ?? "").trim();
	// A writer's label is internal when it leads with the action's own name ("update_task {…}") or carries braces or snake_case ids.
	const plain = label && !label.toLowerCase().startsWith(item.action.toLowerCase()) && !/[{}]|\b[a-z]+_[a-z0-9_]+\b/.test(label) ? label : "";
	switch (item.action) {
		case "log_focus_session": return `${sayMinutes(Number(p.minutes) || 0)} studied`;
		case "harness_sync": return "Lesson summary";
		case "passport_record_step": {
			const step = String(p.step ?? "");
			const part = plain.replace(/:\s*(done|passed|failed)$/i, "").trim();
			const said = step === "passed" ? "passed" : step === "failed" ? "not passed" : step === "komplettering" ? "needs completing" : "done";
			return part ? `${part}: ${said}` : `A course part marked ${said}`;
		}
		case "reflect_session": return String(p.reflection) === "undone" ? "A planned block marked not done" : "A planned block ticked done";
		case "update_task": return p.completed === false ? "A task marked not finished" : p.completed === true ? "A task ticked done" : plain || "A task changed";
		case "create_event": return plain || "An exam date";
		case "rename_course": return plain || "A course renamed";
		case "add_task": return plain || "A new task";
		default: return plain || "A change to your plan";
	}
}

const ORDER: Record<SavedUpdate["state"], number> = { failed: 0, waiting: 1, saved: 2 };

/** What needs the learner first, then what is on its way, then what is saved; newest first inside each. */
export function orderUpdates(updates: readonly SavedUpdate[]): SavedUpdate[] {
	return [...updates].sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.at.localeCompare(a.at));
}

/** One sentence for the whole StudyFlow side: used by the sidebar mark and the line at the foot of Today and of a course. */
export function savedSummary(updates: readonly Pick<SavedUpdate, "state" | "what">[]): { tone: "ok" | "waiting" | "failed"; short: string; line: string } {
	const failed = updates.filter((u) => u.state === "failed").length;
	const pending = updates.filter((u) => u.state === "waiting");
	const waiting = pending.length;
	const n = (k: number, one: string, many: string) => (k === 1 ? `1 ${one}` : `${k} ${many}`);
	if (failed) return { tone: "failed", short: `${failed} not saved`, line: `${n(failed, "update was", "updates were")} not saved in StudyFlow.${waiting ? ` ${n(waiting, "more is", "more are")} waiting.` : ""}` };
	if (waiting) {
		const allSummaries = pending.every((u) => u.what === "Lesson summary");
		return { tone: "waiting", short: `${waiting} waiting`, line: allSummaries ? `Your study time is in StudyFlow. ${n(waiting, "lesson summary is", "lesson summaries are")} waiting.` : `${n(waiting, "update is", "updates are")} on the way to StudyFlow.` };
	}
	return { tone: "ok", short: "", line: "Everything is saved in StudyFlow." };
}

/** What was read of one course from StudyFlow, as a line: "Exam 15 Dec. 0 of 11 parts passed." */
export function courseReadLine(r: { aimMs?: number; resit?: boolean; passed: number; total: number; link?: string }, fmtDay: (ms: number) => string): string {
	if (r.link === "lost") return "StudyFlow no longer has this course.";
	if (r.link === "unreachable") return "Not read yet.";
	const exam = r.aimMs ? `${r.resit ? "Re-exam" : "Exam"} ${fmtDay(r.aimMs)}.` : "No exam booked.";
	return r.total > 0 ? `${exam} ${r.passed} of ${r.total} parts passed.` : exam;
}
