/**
 * Rule 43: what the app writes is English. A StudyFlow calendar title like "CG · Föreläsning" is the course
 * and an event type, not a taught key term, so the event type shows in English. Only a part that is
 * exactly an event-type word (optionally numbered) changes; a title with real content ("Laboration 1:
 * Stabilitet och stegsvar") is a document's name and stays as taught.
 */
const EVENT_WORDS: Record<string, string> = {
	föreläsning: "Lecture",
	laboration: "Lab",
	övning: "Exercise",
	handledning: "Tutorial",
	seminarium: "Seminar",
	lektion: "Lesson",
	tentamen: "Exam",
	omtentamen: "Re-exam",
	redovisning: "Presentation",
	inlämning: "Submission",
	räknestuga: "Problem session",
	workshop: "Workshop",
};

const PART = /^(\p{L}+)(\s+[\p{N}]+[A-Za-z]?)?$/u;

/** "CG · Föreläsning" -> "CG · Lecture"; "MB · Laboration 2" -> "MB · Lab 2". */
export function englishEventTitle(title: string): string {
	return title.split(/(\s[·–-]\s)/).map((part) => {
		const m = PART.exec(part.trim());
		const en = m && Object.prototype.hasOwnProperty.call(EVENT_WORDS, m[1]!.toLowerCase()) ? EVENT_WORDS[m[1]!.toLowerCase()] : undefined;
		return en ? `${en}${m![2] ?? ""}` : part;
	}).join("");
}
