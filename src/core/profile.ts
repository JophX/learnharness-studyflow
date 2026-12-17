/**
 * E03: the learner profile, always present in the prompt (MemGPT's core memory). Pure: the limit, the check and the
 * seed. Facts in the seed come only from the learner's own words (docs/design/USER_VISION_5NOV.md,
 * docs/USER_INSTRUCTIONS.md); anything else is theirs to add on the profile page.
 */
import { estimateTokens } from "./context-pack.ts";

export const PROFILE_MAX_TOKENS = 600;

export const SEED_PROFILE = `- Studies at university, in English and Swedish.
- Likes AI and reinforcement learning.
- Dislikes surface-level learning; wants depth.
- Needs structure and the bigger picture: where a thing fits, and time assigned to it. Long papers without structure do not get read ("too TikTok brain to read").
- Wants practical work outside the app: papers with a structure, code to write and run, demos, games, websites.
- Mostly skips lectures, so the lessons here stand in for them.
- Goal: the highest grade on each exam; old exams matter most.
- Wants tutoring, not answers, on coursework.`;

export type ProfileCheck = { ok: true; tokens: number } | { ok: false; reason: string };

export function checkProfile(text: string): ProfileCheck {
	const t = text.trim();
	if (!t) return { ok: false, reason: "The profile is empty. Write at least one line about yourself." };
	const tokens = estimateTokens(t);
	if (tokens > PROFILE_MAX_TOKENS) return { ok: false, reason: `The profile is about ${Math.round(tokens * 0.75)} words; the limit is about ${Math.round(PROFILE_MAX_TOKENS * 0.75)}, because it is sent with every question. Cut about ${Math.round((tokens - PROFILE_MAX_TOKENS) * 0.75)} words and save again.` };
	return { ok: true, tokens };
}

/** The learner's memory as it enters a prompt: their notes, then the settings they asked for. `extra` is the settings text. */
export const profileBlock = (text: string, extra = ""): string =>
	`# Who the learner is (your memory of them: their own notes and what they asked for; always true)\n${[text.trim() || "Nothing is remembered about them yet.", extra.trim()].filter(Boolean).join("\n\n")}`;
