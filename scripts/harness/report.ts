/** Plain-text tables for the judge and the scenario runner. */
import type { Regression, TranscriptVerdict } from "../../src/agent/subagents/transcript-judge.ts";

const MARK = { true: "good", false: "BAD ", null: " -- " } as const;

export function formatVerdict(name: string, v: TranscriptVerdict): string {
	if (v.skipped) return `${name}: not judged (${v.skipped})`;
	const rows = v.questions.map((q) => `  ${String(q.n).padStart(2)}. ${MARK[String(q.good) as "true" | "false" | "null"]}  ${q.question}\n        ${q.evidence || "(no evidence given)"}`);
	return `${name}: ${v.good} good, ${v.bad} bad, ${v.na} not applicable\n${rows.join("\n")}`;
}

export interface ScenarioRow { id: string; turns: number; ended: string; errors: number; verdict: TranscriptVerdict }

export function formatTable(rows: ScenarioRow[], deltas: Record<string, number> = {}, regressions: Regression[] = []): string {
	const head = `${"scenario".padEnd(22)} ${"turns".padStart(5)} ${"good".padStart(4)} ${"bad".padStart(3)} ${"n/a".padStart(3)} ${"vs base".padStart(7)}  bad questions`;
	const body = rows.map((r) => {
		const bad = r.verdict.questions.filter((q) => q.good === false).map((q) => q.n).join(",");
		const d = deltas[r.id];
		const skipped = r.verdict.skipped;
		const note = r.errors ? `  [${r.errors} run error(s), ended: ${r.ended}]` : r.ended !== "ran all turns" ? `  [${r.ended}]` : "";
		return `${r.id.padEnd(22)} ${String(r.turns).padStart(5)} ${skipped ? "  --" : String(r.verdict.good).padStart(4)} ${skipped ? " --" : String(r.verdict.bad).padStart(3)} ${skipped ? " --" : String(r.verdict.na).padStart(3)} ${d === undefined ? "     --" : (d > 0 ? `+${d}` : String(d)).padStart(7)}  ${skipped ? `not judged: ${skipped.slice(0, 50)}` : bad || "none"}${note}`;
	});
	const reg = regressions.length ? `\n\nREGRESSIONS (good in the baseline, bad now):\n${regressions.map((g) => `  ${g.scenario} #${g.n} ${g.question}\n      was: ${g.was}\n      now: ${g.now}`).join("\n")}` : "";
	return [head, ...body].join("\n") + reg;
}
