/**
 * Code on a slide arrives from the PDF as one paragraph per line, each led by the slide's own line number ("1 // Application
 * code", "2", "3 // Make context A active"). Here such a run becomes one fenced block with its lines kept and the numbers taken
 * off. Pure and idempotent: text already fenced is left as it is.
 */
const NUMBERED = /^(\d{1,3})(?:[ \t]+(.*))?$/;
const CODEISH = /[;{}()=<>\[\]]|\/\/|#include|\b(?:int|void|float|return|if|for|while|const|struct)\b/;

export function fenceNumberedCode(text: string): string {
	if (!/(^|\n)1([ \t]|\n|$)/.test(text)) return text;
	const lines = text.split("\n");
	const out: string[] = [];
	let fenced = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		if (/^\s*```/.test(line)) fenced = !fenced;
		const first = fenced ? null : NUMBERED.exec(line.trim());
		if (!first || first[1] !== "1") { out.push(line); continue; }
		// Collect 1, 2, 3 ... (blank lines between them are the PDF's paragraph breaks).
		const code: string[] = [first[2] ?? ""];
		let end = i;
		let expect = 2;
		for (let j = i + 1; j < lines.length; j++) {
			if (!lines[j]!.trim()) continue;
			const m = NUMBERED.exec(lines[j]!.trim());
			if (!m || Number(m[1]) !== expect) break;
			code.push(m[2] ?? "");
			end = j;
			expect++;
		}
		const real = code.some((c) => CODEISH.test(c)) || code.some((c) => c === "");
		if (code.length >= 3 && real) {
			const body = code.join("\n").replace(/\s+$/, "");
			if (out.length && out[out.length - 1]!.trim()) out.push("");
			out.push("```", body, "```");
			i = end;
		} else out.push(line);
	}
	return out.join("\n");
}

/** A section's text as blocks, code kept as code. */
export function codeSegments(text: string): { code: boolean; text: string }[] {
	const parts: { code: boolean; text: string }[] = [];
	const re = /(^|\n)```[^\n]*\n([\s\S]*?)\n```(?=\n|$)/g;
	let at = 0;
	for (let m = re.exec(text); m; m = re.exec(text)) {
		const start = m.index + m[1]!.length;
		if (start > at) parts.push({ code: false, text: text.slice(at, m.index) });
		parts.push({ code: true, text: m[2]! });
		at = m.index + m[0].length;
	}
	if (at < text.length) parts.push({ code: false, text: text.slice(at) });
	return parts;
}
