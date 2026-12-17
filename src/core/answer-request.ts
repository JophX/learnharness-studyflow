/** Is this learner message a request for the answer ("just tell me the answer", "show me the solution", "I give up")? */
export function isAnswerRequest(text: string): boolean {
	const t = text.toLowerCase();
	return /\b(?:tell|show|give|gimme|reveal|see)\b[^.?!\n]{0,24}\b(?:answer|solution|result)\b/.test(t)
		|| /\bwhat(?:'s| is| was)? the (?:answer|solution)\b/.test(t)
		|| /\b(?:i give up|i surrender|answer please|just the answer)\b/.test(t)
		|| /(?:säg|visa|ge|berätta)[^.?!\n]{0,24}(?:svaret|lösningen)/.test(t);
}

const DONT_KNOW = /\b(?:idk|dunno|i ?(?:really |honestly )?(?:don'?t|do not) (?:really )?know|no (?:idea|clue)|not sure|i (?:have|got) no (?:idea|clue)|i'?m (?:so |completely |totally |really )?(?:lost|confused|stuck)|(?:completely |totally )?(?:lost|confused|stuck)|(?:jag )?vet (?:inte|ej)|ingen aning|förstår inte)\b/g;
const FILLER = /\b(?:sorry|honestly|really|tbh|haha|lol|um+|uh+|hm+|ok|okay|yeah|man)\b/g;
const words = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * A typed "I don't know" ("idk", "no idea", "I'm lost", "vet inte"): the same signal as the dock's "I don't know" choice,
 * so a learner who types it is met the same way everywhere (10 Nov, ENG-06: "idk, I'm lost" was judged as a wrong
 * attempt and drew a verdict on it). A hedge with a guess in it ("not sure, 24?") is an attempt, not this.
 */
export function isDontKnowText(text: string): boolean {
	const t = text.toLowerCase().replace(/[’`]/g, "'").trim();
	if (!t || t.length > 120 || !new RegExp(DONT_KNOW.source).test(t)) return false;
	return words(t.replace(DONT_KNOW, " ").replace(FILLER, " ")) === "";
}

/** Ruling 7 Nov 2026: after a real attempt the first ask for the answer gets a hint, the SECOND consecutive ask gets the worked answer. */
export const ASKS_FOR_ANSWER = 2;

/** One learner reply as an ask: an answer request, or an explicit "I don't know" (a question tool's dontKnow result, or typed). */
export const isAskText = (text: string): boolean => isAnswerRequest(text) || /dontKnow/.test(text) || isDontKnowText(text);

/** The run of consecutive asks after these learner replies, oldest first (any other reply ends the run). The ONE counting rule, for prose and card. */
export function askRunOf(replies: readonly string[]): number {
	let n = 0;
	for (const r of replies) n = isAskText(r) ? n + 1 : 0;
	return n;
}

/** Does a run of asks earn the worked answer? */
export const answerEarned = (run: number | undefined): boolean => (run ?? 0) >= ASKS_FOR_ANSWER;

/** For each answered question tool call in a view transcript: the ask run as of that answer. Keyed by toolCallId. */
export function askRunsByCall(messages: readonly { role: string; parts: readonly { type: string; text?: string; toolCallId?: string; state?: string; output?: unknown }[] }[]): Map<string, number> {
	const out = new Map<string, number>();
	const replies: string[] = [];
	for (const m of messages) {
		if (m.role === "user") {
			const text = m.parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join(" ");
			if (text.trim()) replies.push(text);
			continue;
		}
		for (const p of m.parts) {
			if (!/^tool-(quiz|probe|ask_user_question|explain|recall)$/.test(p.type) || p.state !== "output-available") continue;
			const a = (p.output ?? {}) as { dontKnow?: boolean; text?: string; other?: string };
			replies.push(a.dontKnow ? "dontKnow" : (a.text ?? a.other ?? "answered"));
			if (p.toolCallId) out.set(p.toolCallId, askRunOf(replies));
		}
	}
	return out;
}
