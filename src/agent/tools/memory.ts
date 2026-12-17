/**
 * The memory family, for every student-facing agent: `memory` keeps a short plain note about the student (or edits or
 * drops one), `change_setting` changes how the app works with them. Both write the real stores and reply in the words
 * the agent should pass on. Like Claude Code's memory, used sparingly: only for what matters in a later session.
 */
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { SETTING_KEYS } from "../../core/preferences.ts";
import { changeSetting, forgetNote, rememberNote, updateNote } from "../../store/learner-memory.ts";

const memoryIn = Type.Object({
	action: Type.Union([Type.Literal("remember"), Type.Literal("update"), Type.Literal("forget")], { description: "remember: keep a new note. update: replace an existing note's wording. forget: drop a note." }),
	note: Type.Optional(Type.String({ description: "remember and update: the note, one plain sentence about the student, in third person or imperative (\"Prefers short answers\")." })),
	match: Type.Optional(Type.String({ description: "update and forget: a few words of the existing note, as it appears in your context." })),
});

const settingIn = Type.Object({
	setting: Type.Union(SETTING_KEYS.map((k) => Type.Literal(k))),
	value: Type.String({ description: "lesson_length: short|normal|long. quiz_frequency: none|rare|normal|often. language: a language name (Swedish). tone: gentle|direct|playful|formal. theme: dark|light. text_size: small|normal|large|larger or 12-24. voice_input_language: a language name. \"default\" undoes the change." }),
	today: Type.Optional(Type.Boolean({ description: "true when they said only for today (lesson_length, quiz_frequency, language, tone)." })),
	their_words: Type.Optional(Type.String({ description: "Their own words for the request, quoted short (\"stop quizzing me every message\"): shown to you on every later turn as a standing request." })),
});

export function memoryTools(): Record<string, AgentTool<any>> {
	return {
		memory: {
			name: "memory",
			label: "memory",
			description: "Your long-term memory of this student, shown to every later session. Remember only what will matter later: a preference, a goal, a recurring misconception, what works for them, life context they shared. Not what happened in this lesson (that is recorded elsewhere). Always when they say \"remember that...\" (forget: \"forget that...\"). Update or forget when something changes or they ask. The student can read and edit these notes.",
			parameters: memoryIn,
			execute: serverExecute("memory", memoryIn, async ({ action, note, match }): Promise<string> => {
				const r = action === "remember" ? rememberNote(note ?? "")
					: action === "update" ? updateNote(match ?? "", note ?? "")
					: forgetNote(match ?? "");
				if (!r.ok) throw new Error(r.reason);
				return r.message;
			}),
		},
		change_setting: {
			name: "change_setting",
			label: "change_setting",
			description: "Change a setting for the student when they ask in chat: lesson length, how often you quiz them, the language you speak, your tone, the app's light or dark theme, text size, or the voice-input language. Say plainly what changed. Call it IN THE SAME TURN they ask (\"stop quizzing me\" is quiz_frequency none, \"shorter\" is lesson_length short): saying \"fair, no more quizzes\" without the call is forgotten next turn, and only this call makes the request hold, because it then shows in your State block and question cards are refused. Not for dates: exams and deadlines live in StudyFlow.",
			parameters: settingIn,
			execute: serverExecute("change_setting", settingIn, async ({ setting, value, today, their_words }): Promise<string> => {
				const r = changeSetting(setting, value, { today: Boolean(today), ...(their_words ? { words: their_words } : {}) });
				if (!r.ok) throw new Error(r.reason);
				return r.message;
			}),
		},
	};
}
