/** What a lesson said a taught idea is (the step's worked answer), kept so a review card has something to check against when the course has no uploaded material. data/review/lesson-answers.json. */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

const FILE = () => path.join(PATHS.data, "review", "lesson-answers.json");
const MAX = 400;

export function lessonAnswers(): Record<string, string> {
	try {
		return JSON.parse(fs.readFileSync(FILE(), "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

/** A short answer: whole sentences up to MAX characters. */
export function shortAnswer(text: string): string {
	const t = text.replace(/\s+/g, " ").trim();
	if (t.length <= MAX) return t;
	const cut = t.slice(0, MAX);
	const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
	return end > 60 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

/** Keeps the first answer a lesson gave for an idea; later lessons do not overwrite it. */
export function noteLessonAnswer(name: string, text: string): void {
	const a = shortAnswer(text);
	if (!name || !a) return;
	const all = lessonAnswers();
	if (all[name]) return;
	all[name] = a;
	fs.mkdirSync(path.dirname(FILE()), { recursive: true });
	fs.writeFileSync(FILE(), JSON.stringify(all, null, 1));
}
