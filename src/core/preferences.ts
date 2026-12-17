/**
 * Student-level preferences the student can set by saying so in any chat ("make lessons shorter", "no quizzes today",
 * "speak Swedish"). Four live here because no setting existed for them (lesson length, quiz frequency, language, tone);
 * three map onto existing app settings (theme, text size, voice-input language). Pure: the list, validation, wording.
 */
import { DICTATION_LANGUAGES } from "./dictation.ts";

export const LESSON_LENGTHS = ["short", "normal", "long"] as const;
export const QUIZ_FREQUENCIES = ["none", "rare", "normal", "often"] as const;
export const TONES = ["gentle", "direct", "playful", "formal"] as const;

/** Preferences kept for the teaching agents (they read them in their context). */
export const TEACHING_KEYS = ["lesson_length", "quiz_frequency", "language", "tone"] as const;
export type TeachingKey = (typeof TEACHING_KEYS)[number];
/** Settings that already exist in the app. */
export const APP_KEYS = ["theme", "text_size", "voice_input_language"] as const;
export const SETTING_KEYS = [...TEACHING_KEYS, ...APP_KEYS] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export interface StoredPreference {
	value: string;
	/** Last day it holds, YYYY-MM-DD (set by "today"). */
	until?: string;
	/** Their own words for it ("stop quizzing me every message"), kept for the State block's standing request. */
	words?: string;
}
export type StoredPreferences = Partial<Record<TeachingKey, StoredPreference>>;

const RESET = new Set(["default", "reset", "usual", "off", "clear"]);
export const isReset = (v: string) => RESET.has(v.trim().toLowerCase());

/** The wording each value gets in the agents' context. */
const SENTENCE: Record<TeachingKey, (v: string) => string> = {
	lesson_length: (v) => v === "short" ? "Wants short lessons: keep each turn brief, teach one small step at a time."
		: v === "long" ? "Wants long, thorough lessons: go deeper, with more worked examples and connections." : "Lesson length: the usual.",
	quiz_frequency: (v) => v === "none" ? "Wants no quizzes or check questions: teach by explaining and examples, and only ask a question when they ask to be tested."
		: v === "rare" ? "Wants few quizzes: ask a check question only at the end of a section, not after every step."
		: v === "often" ? "Likes frequent quizzing: check understanding after every small step." : "Quizzing: the usual.",
	language: (v) => `Wants you to speak ${v}: write every reply in ${v} (keep established technical terms recognisable, with the English term in brackets when it helps).`,
	tone: (v) => v === "gentle" ? "Wants a gentle, encouraging tone." : v === "direct" ? "Wants a direct tone: no padding, no cheerleading, say what is right and wrong plainly."
		: v === "playful" ? "Wants a light, playful tone." : "Wants a formal, precise tone.",
};

/** The same preference as a short phrase for the student ("Short lessons"). */
const PHRASE: Record<TeachingKey, (v: string) => string> = {
	lesson_length: (v) => `${v[0]!.toUpperCase()}${v.slice(1)} lessons`,
	quiz_frequency: (v) => v === "none" ? "No quizzes" : v === "rare" ? "Few quizzes" : v === "often" ? "Frequent quizzes" : "Quizzes as usual",
	language: (v) => `Speak ${v}`,
	tone: (v) => `${v[0]!.toUpperCase()}${v.slice(1)} tone`,
};

export function describePreference(key: TeachingKey, p: StoredPreference): string {
	const base = SENTENCE[key](p.value);
	return p.until ? `${base} (Only until the end of ${p.until}.)` : base;
}

/** A standing request the teacher must keep on every turn, from the stored preferences: no quizzes, shorter lessons. State, not wording. */
export function standingRequests(all: StoredPreferences): { quiet: boolean; lines: string[] } {
	const lines: string[] = [];
	const q = all.quiz_frequency, l = all.lesson_length;
	const until = (p: StoredPreference) => (p.until ? "until the end of today" : "until they lift it");
	if (q && (q.value === "none" || q.value === "rare")) lines.push(`${q.words ?? PHRASE.quiz_frequency(q.value)}, ${until(q)}`);
	if (l && l.value === "short") lines.push(`${l.words ?? PHRASE.lesson_length(l.value)}, ${until(l)}`);
	return { quiet: q?.value === "none", lines };
}

export function phrasePreference(key: TeachingKey, p: StoredPreference): string {
	return p.until ? `${PHRASE[key](p.value)} today` : PHRASE[key](p.value);
}

export type Checked = { ok: true; value: string } | { ok: false; reason: string };

const oneOf = (list: readonly string[], v: string, what: string): Checked => list.includes(v) ? { ok: true, value: v } : { ok: false, reason: `${what} is one of: ${list.join(", ")}.` };

/** Validate and normalise a value for a key ("default" resets and is handled by the caller). */
export function checkValue(key: SettingKey, raw: string): Checked {
	const v = raw.trim();
	const l = v.toLowerCase();
	switch (key) {
		case "lesson_length": return oneOf(LESSON_LENGTHS, l, "Lesson length");
		case "quiz_frequency": return oneOf(QUIZ_FREQUENCIES, l, "Quiz frequency");
		case "tone": return oneOf(TONES, l, "Tone");
		case "language": return v.length >= 2 && v.length <= 40 && /^[\p{L}][\p{L} ()'-]*$/u.test(v) ? { ok: true, value: v.charAt(0).toUpperCase() + v.slice(1) } : { ok: false, reason: "Give the language by name, for example Swedish." };
		case "theme": return oneOf(["dark", "light"], l, "Theme");
		case "text_size": {
			const named: Record<string, number> = { small: 14, normal: 16, large: 18, larger: 20 };
			const n = named[l] ?? Number(l);
			return Number.isFinite(n) && n >= 12 && n <= 24 ? { ok: true, value: String(Math.round(n)) } : { ok: false, reason: "Text size is small, normal, large, larger, or a number from 12 to 24." };
		}
		case "voice_input_language": {
			const hit = DICTATION_LANGUAGES.find((d) => d.code.toLowerCase() === l || d.label.toLowerCase() === l);
			return hit ? { ok: true, value: hit.code } : { ok: false, reason: "That language is not available for voice input." };
		}
	}
}

/** YYYY-MM-DD in local time. */
export const ymdLocal = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The stored preferences still in force on `now`. */
export function activePreferences(all: StoredPreferences, now: Date): StoredPreferences {
	const today = ymdLocal(now);
	return Object.fromEntries(Object.entries(all).filter(([, p]) => p && (!p.until || p.until >= today))) as StoredPreferences;
}
