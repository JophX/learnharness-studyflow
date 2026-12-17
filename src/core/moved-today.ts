/**
 * What moved today, from the evidence ledger (learner/observations.jsonl): the ideas checked, and of those the ones an
 * unhinted right answer strengthened. Progress is what the learner can do now, not minutes spent (rule 1). Pure.
 */
export interface LedgerLine { at: string; correct: boolean; hinted?: boolean; targets: { folder: string; unit: string; role: string }[] }

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function movedToday(lines: readonly LedgerLine[], now: Date): { checked: number; strengthened: number } {
	const checked = new Set<string>(), strengthened = new Set<string>();
	for (const l of lines) {
		if (!sameDay(new Date(l.at), now)) continue;
		for (const t of l.targets) {
			if (t.role === "link") continue;
			const k = `${t.folder}:${t.unit}`;
			checked.add(k);
			if (l.correct && !l.hinted) strengthened.add(k);
		}
	}
	return { checked: checked.size, strengthened: strengthened.size };
}

/** What was checked today, or "" (not read yet, or nothing yet: a line that says only "nothing" tells a student nothing). */
export function movedText(m: { checked: number; strengthened: number } | null): string {
	if (!m) return "";
	if (!m.checked) return "";
	const s = `${m.checked} idea${m.checked === 1 ? "" : "s"} checked today`;
	return m.strengthened ? `${s}, ${m.strengthened} stronger` : s;
}

/** The review line on Today. null = not read yet: a neutral line, never "Nothing is fading" before the answer is in. */
export function dueText(due: number | null): string {
	if (due === null) return "Checking what is fading...";
	return due ? `${due} concept${due === 1 ? "" : "s"} to review` : "Nothing is fading right now";
}
