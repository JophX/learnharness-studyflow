/**
 * "Read aloud automatically": the pure rules (no React, no browser) so they can be unit-tested.
 *  - which text of an assistant turn is read: every text block of the turn that is complete, in order, each as soon as it is complete;
 *  - how a question is spoken: the stem, then every option in full as "A: ..., B: ...";
 *  - which blocks are read by themselves: only ones that appear after the page was opened, once each, never the history.
 */

const AUTO_KEY = "lh:read-aloud:auto";
export const AUTO_READ_EVENT = "lh:read-aloud-auto";

/** The setting lives with the other read-aloud settings (localStorage, per device); ON until the learner turns it off (10 Nov: the tutor speaks by default). */
export function getAutoRead(): boolean {
	try {
		return window.localStorage.getItem(AUTO_KEY) !== "0";
	} catch {
		return true;
	}
}
export function setAutoRead(on: boolean) {
	try {
		window.localStorage.setItem(AUTO_KEY, on ? "1" : "0");
	} catch {} // storage blocked: the choice applies until the page is reloaded
	window.dispatchEvent(new CustomEvent(AUTO_READ_EVENT, { detail: on }));
}

type Part = { type: string; text?: string };

/** The newest text block of an assistant turn: its id (message id + part index) and text. Null when the turn has no text. */
export function lastTextBlock(messageId: string, parts: readonly Part[]): { id: string; text: string } | null {
	for (let i = parts.length - 1; i >= 0; i--) {
		const p = parts[i]!;
		if (p.type === "text" && typeof p.text === "string" && p.text.trim()) return { id: `${messageId}:${i}`, text: p.text.trim() };
	}
	return null;
}

/**
 * Every text block of the turn that is complete, in order: the blocks after the learner's last message. While the reply is
 * still streaming, a block counts as complete only once something follows it (another block, a tool call, a question), so
 * the first sentences are spoken while the rest is still being written; once the turn is over every block counts.
 * Ids are message id + part index, so a block is offered once however often the list is rebuilt.
 */
export function completedTextBlocks(messages: readonly { id: string; role: string; parts: readonly Part[] }[], streaming: boolean): { id: string; text: string }[] {
	let from = messages.length;
	while (from > 0 && messages[from - 1]!.role !== "user") from--;
	const out: { id: string; text: string }[] = [];
	for (let m = from; m < messages.length; m++) {
		const msg = messages[m]!;
		if (msg.role !== "assistant") continue;
		const lastMessage = m === messages.length - 1;
		msg.parts.forEach((p, i) => {
			if (p.type !== "text" || typeof p.text !== "string" || !p.text.trim()) return;
			if (streaming && lastMessage && !msg.parts.slice(i + 1).some((q) => q.type !== "step-start" && q.type !== "reasoning")) return;
			out.push({ id: `${msg.id}:${i}`, text: p.text.trim() });
		});
	}
	return out;
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** An option as one thing to say: "A: label. Description." The description is part of the choice, so it is read too. */
export function optionSpeech(label: string, description?: string): string {
	const l = label.trim().replace(/[.;]+$/, "");
	const d = description?.trim();
	return d ? `${l}. ${d}` : l;
}

/** Options as they are shown, spoken in full, "A: first, with its detail. B: second". Options may be plain labels or label plus detail. */
export function optionsSpeech(options: readonly (string | { label: string; description?: string })[]): string {
	return options
		.map((o, i) => [LETTERS[i] ?? String(i + 1), typeof o === "string" ? o.trim() : optionSpeech(o.label, o.description)] as const)
		.filter(([, o]) => o)
		.map(([l, o]) => `${l}: ${o.replace(/[.;]+$/, "")}`)
		.join(". ");
}

/** What is read for a question: the stem, its details, then the options in the order the learner sees them. Markdown/code is removed later by stripForSpeech. */
export function questionSpeech(q: { question: string; details?: string; options?: readonly (string | { label: string; description?: string })[]; lead?: string }): string {
	const stem = q.question.trim();
	const parts = [/[.?!:]$/.test(stem) ? stem : `${stem}.`];
	if (q.details?.trim()) parts.push(q.details.trim());
	if (q.lead?.trim()) parts.push(q.lead.trim());
	const opts = optionsSpeech(q.options ?? []);
	if (opts) parts.push(`${opts}.`);
	return parts.join("\n\n");
}

/** One spoken line that tells the listener how a check form is answered (they cannot see the card): put in order, points marked on the picture,
 *  lettered picture cards. Nothing for a plain pick. */
export function formLead(q: { form?: string; figure?: string; options?: readonly { region?: unknown; figure?: unknown }[] }): string | undefined {
	const opts = q.options ?? [];
	if (q.form === "order") return "Put these in order, first to last.";
	if (q.figure && opts.length > 0 && opts.every((o) => o.region)) return "The options are marked on the picture with the same letters.";
	if (opts.some((o) => o.figure)) return "Each option is a picture, lettered the same.";
	return undefined;
}

/** The text of feedback after an answer: right or wrong, the right answer when it was wrong, then the explanation. */
export function feedbackSpeech(f: { correct?: boolean; correctAnswer?: string; explanation?: string }): string {
	const out: string[] = [];
	if (f.correct === true) out.push("Correct.");
	else if (f.correct === false) out.push(f.correctAnswer?.trim() ? `Not quite. The answer is ${f.correctAnswer.trim()}.` : "Not quite.");
	if (f.explanation?.trim()) out.push(f.explanation.trim());
	return out.join(" ");
}

/** The session wrap-up as speech: what was worked on, what is solid, what is shaky, the next step. */
export function recapSpeech(r: { worked: string; solid: readonly string[]; shaky: readonly string[]; next?: string }): string {
	const out = [r.worked.trim()];
	if (r.solid.length) out.push(`Solid now: ${r.solid.join("; ")}.`);
	if (r.shaky.length) out.push(`Still shaky: ${r.shaky.join("; ")}.`);
	if (r.next?.trim()) out.push(`Next: ${r.next.trim()}`);
	return out.filter(Boolean).join("\n\n");
}

/** The course "Next step" card as speech: the goal, the facts line, then the main action. */
export function nextStepSpeech(v: { goal?: string; factsLine?: string; primary?: string }): string {
	return ["Next step.", v.goal, v.factsLine, v.primary].filter((x): x is string => Boolean(x && x.trim())).map((x) => (/[.!?]$/.test(x.trim()) ? x.trim() : `${x.trim()}.`)).join(" ");
}

/**
 * Decides what is read automatically. `prime` takes what is already on the page when it opens (history: never read);
 * `offer` is true once for each id that appears afterwards.
 */
export function createAutoReadTracker() {
	const seen = new Set<string>();
	let primed = false;
	return {
		get primed() {
			return primed;
		},
		prime(ids: Iterable<string>) {
			if (primed) return;
			primed = true;
			for (const id of ids) seen.add(id);
		},
		offer(id: string): boolean {
			if (!primed || seen.has(id)) return false;
			seen.add(id);
			return true;
		},
		/** Another chat was opened: its history is not read either. */
		reset() {
			seen.clear();
			primed = false;
		},
	};
}
