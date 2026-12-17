/**
 * A learner who dictates gets words wrong ("Ross" for ROS). Correcting it ("ROS, not Ross", "ROS is spelled R-O-S") shames
 * the slip; the teacher should just read the word they meant (11 Nov: third sighting, the prompt never held it). Pure, narrow:
 * a token of the learner's latest message appears in a correction frame next to a DIFFERENT token within edit distance 2
 * ("X, not Y", "X (not Y)", "not Y but X", "Y is spelled", "spelled X"), or the reply spells a word out letter by letter whose
 * letters land within 2 edits of a token of theirs. "Not a crash" and other plain contrasts stay allowed: the two words must be near-spellings.
 */

const MIN = 3;
const words = (s: string): string[] => (s.toLowerCase().replace(/["“”]/g, " ").match(/[a-zåäö][a-zåäö'0-9-]*/g) ?? []).map((w) => w.replace(/^[-']+|[-']+$/g, "")).filter(Boolean);

export function editDistance(a: string, b: string): number {
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const cur = [i];
		for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
		prev = cur;
	}
	return prev[b.length]!;
}

const near = (x: string, y: string): boolean => x !== y && x.length >= MIN && y.length >= MIN && editDistance(x, y) <= 2;

/** The slip the reply corrects ({said, meant}), or undefined when it does not correct how a word of theirs came through. */
export function dictationCorrection(reply: string, learnerText: string): { said: string; meant: string } | undefined {
	const theirs = new Set(words(learnerText).filter((w) => w.length >= MIN));
	if (!theirs.size) return undefined;
	const text = reply.replace(/["“”]/g, " ");
	const pairs: [string, string][] = []; // [X (meant), Y (their token)]
	for (const m of text.matchAll(/([\w'-]+)\s*(?:,|\(|;|—|-)?\s*\(?\s*not\s+([\w'-]+)/gi)) pairs.push([m[1]!.toLowerCase(), m[2]!.toLowerCase()]);
	for (const m of text.matchAll(/\bnot\s+([\w'-]+)\s*,?\s*but\s+([\w'-]+)/gi)) pairs.push([m[2]!.toLowerCase(), m[1]!.toLowerCase()]);
	for (const [x, y] of pairs) if (theirs.has(y) && near(x, y)) return { said: y, meant: x };
	// "Y is spelled ...": their own token named as the thing being spelled.
	for (const m of text.matchAll(/([\w'-]+)\s+is\s+spelled\b/gi)) { const y = m[1]!.toLowerCase(); if (theirs.has(y)) return { said: y, meant: "" }; }
	// "spelled X" / "spelled with ...": X a near-spelling of one of their tokens.
	for (const m of text.matchAll(/\bspell(?:ed|s|ing)?\s+(?:it\s+|that\s+|as\s+)?([\w'-]+)/gi)) { const x = m[1]!.toLowerCase(); for (const y of theirs) if (near(x, y)) return { said: y, meant: x }; }
	// Letter by letter: R-O-S.
	for (const m of text.matchAll(/\b[A-Za-z](?:-[A-Za-z]){2,}\b/g)) {
		const joined = m[0].replace(/-/g, "").toLowerCase();
		for (const y of theirs) if (editDistance(joined, y) <= 2 && joined.length >= MIN) return { said: y, meant: joined };
	}
	return undefined;
}
