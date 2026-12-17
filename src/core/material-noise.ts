/**
 * What in a course folder is not material at all (12 Nov, docs/design/material-lifecycle.md step 1): empty files, placeholders,
 * what a program wrote by itself (a LaTeX log, MATLAB's search path), a second copy of a file the folder already holds, and the
 * LaTeX source of a PDF that is kept. Such a file is SET ASIDE: kept, listed as skipped, never deleted, and left out of the
 * sort, the skill map and the learner model. Pure: reads only what it is given. Judged from the text, never from a name alone,
 * except the source-of-a-PDF rule, which needs both files to be there.
 */

export interface NoiseInput {
	fileName?: string;
	kind: string;
	words: number;
	/** The start of the text (a few hundred characters are enough). */
	head: string;
	/** Pages that are pictures only: no text yet, but not empty (they can be transcribed). */
	scanned?: boolean;
}

/** The plain reason a file is set aside, or null when it is material. */
export function noiseOf(d: NoiseInput): string | null {
	if (d.kind === "note") return null;
	const head = d.head.replace(/^﻿/, "").trimStart();
	if (d.words === 0 && !d.scanned) return "empty: there is no text in it";
	if (d.words <= 3 && head.trim().length < 40 && !d.scanned) return "a placeholder with almost nothing in it";
	// Line starts within the first lines: a section title the reader added may come first.
	const top = head.slice(0, 300);
	if (/^This is (?:pdf|Lua|Xe|e-|Ti?)?(?:La)?TeX\b|^This is BibTeX\b/im.test(top)) return "a log LaTeX writes while it builds a PDF";
	if (/^\s*function\s+p\s*=\s*pathdef\b|^\s*%\s*PATHDEF\b/im.test(top)) return "MATLAB's own list of folders to search, written by MATLAB";
	if (/\b(?:auto-?generated|automatically generated|generated automatically|do not edit)\b/i.test(head.slice(0, 400))) return "made by a program, not written to study from";
	return null;
}

/** "planning.tex" beside "planning.pdf" (same place, same name): the source of a PDF the folder keeps. */
export function isSourceOf(tex: { title: string; fileName?: string }, pdf: { title: string; kind: string }): boolean {
	return /\.tex$/i.test(tex.fileName ?? "") && pdf.kind === "pdf" && tex.title === pdf.title;
}
