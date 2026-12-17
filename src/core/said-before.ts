/**
 * "Said once" for the learner's screen and ear (10 Nov 2026): a text that substantially repeats a message already delivered in
 * the same turn is never shown or spoken a second time. The model often writes the opening through send_to_user and then
 * writes it again as plain text, nearly word for word ("Look through the boxes" for "Read through the boxes"), sometimes in
 * the same step as the next question card. The rule is about the words, not about how the message ends. Pure, browser-safe.
 */

const SHORTEST = 6; // content words in the shorter text; below this only an exact copy counts (a short line proves nothing)
const REPEAT_AT = 0.6; // share of the shorter text's content words that the other text also has

/** Content words: lower case, letters and digits, 4+ characters (or a number). */
function words(text: string): Set<string> {
	return new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 4 || /^\d+$/.test(t)));
}

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** Does `text` say what `earlier` already said (the shorter one's content words mostly appear in the other)? */
export function repeatsMessage(text: string, earlier: string): boolean {
	const a = flat(text), b = flat(earlier);
	if (!a || !b) return false;
	if (a === b) return true;
	const x = words(a), y = words(b);
	const small = Math.min(x.size, y.size);
	if (small < SHORTEST) return false;
	let both = 0;
	for (const t of x) if (y.has(t)) both++;
	return both / small >= REPEAT_AT;
}

/**
 * Is this text a repeat of anything said earlier? `growing` is a text still being written: its first words are a copy so far
 * when they open an earlier message, so it is held back from the first word instead of flashing and then vanishing.
 */
export function repeatsAny(text: string, earlier: readonly string[], growing = false): boolean {
	const a = flat(text);
	if (!a) return false;
	return earlier.some((e) => repeatsMessage(a, e) || (growing && flat(e).toLowerCase().startsWith(a.toLowerCase())));
}

/**
 * The card wins (11 Nov 2026): a message that ends by asking what the question card of the same turn asks is the same ask
 * twice. The card is the answerable one, so the trailing ask (the longest run of closing sentences whose content words the
 * card's question and details mostly contain) is cut from the message; the rest of the message is untouched. Returns the
 * message unchanged when nothing qualifies, and never empties it. Never reaches into a code block. Same containment
 * machinery as repeatsMessage, no word lists.
 */
export function withoutAskRepeatedBy(text: string, card: string): string {
	const cardWords = words(card);
	const fence = text.lastIndexOf("```");
	const head = fence < 0 ? "" : text.slice(0, text.indexOf("\n", fence) < 0 ? text.length : text.indexOf("\n", fence) + 1);
	const sentences = text.slice(head.length).trimEnd().split(/(?<=[.!?])\s+/).filter(Boolean);
	for (let n = Math.min(3, sentences.length); n >= 1; n--) {
		const tail = sentences.slice(-n).join(" ");
		const w = words(tail);
		if (w.size < SHORTEST) continue;
		let both = 0;
		for (const t of w) if (cardWords.has(t)) both++;
		if (both / w.size < REPEAT_AT) continue;
		const kept = (head + sentences.slice(0, -n).join(" ")).trimEnd();
		return kept.trim() ? kept : text;
	}
	return text;
}
