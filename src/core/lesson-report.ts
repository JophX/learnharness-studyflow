/** E04: the report a teacher files when a lesson ends, and how it is told back as the next lesson's "last time". */
export interface LessonReport {
	at: string;
	chatId: string;
	folder?: string;
	lesson?: string;
	title?: string;
	skills: { skill: string; evidence: string; held: "solid" | "shaky" }[];
	misconceptions: { said: string; concept?: string }[];
	interest?: string;
	pace: "slow" | "steady" | "fast";
	words: { said: string; concept?: string }[];
	/** Catch-up sessions: the item missed (any kind), and the parts there was no time for (importance 1 = most exam-important). */
	item?: { id: string; kind: string; title: string; date: string };
	stillToDo?: { topic: string; minutes: number; importance: number }[];
	bridges: { concept: string; via?: string; outcome: "success" | "hinted" | "failed" | "mention" }[];
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** One short paragraph for the pack's part 7; the pack clips it to 500 characters. */
export function formatLastTime(r: LessonReport): string {
	const held = r.skills.map((s) => `${s.skill} (${s.held})`).join(", ");
	return [
		`${r.lesson ? `${r.lesson} ` : ""}${r.title ?? "the last lesson"}: pace ${r.pace}.`,
		held ? `Showed: ${clip(held, 160)}.` : "",
		r.misconceptions.length ? `Still open: ${clip(r.misconceptions.map((m) => `"${m.said}"`).join("; "), 160)}.` : "",
		r.interest ? `Interest: ${clip(r.interest, 80)}.` : "",
		r.words.length ? `Their words: ${clip(r.words.map((w) => `"${w.said}"`).join("; "), 100)}.` : "",
	].filter(Boolean).join(" ");
}
