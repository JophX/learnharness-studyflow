/**
 * Play the fixed learner scenarios against the SANDBOX, save each transcript, judge each with the twelve questions, print a table,
 * and compare with a saved baseline ("no script gets worse").
 *   node scripts/sandbox.mjs start
 *   node node_modules/tsx/dist/cli.mjs scripts/run-scenarios.ts [--only id[,id]] [--turns N] [--out dir] [--save-baseline] [--baseline file] [--rejudge dir]
 * --rejudge dir: play nothing; judge the saved <id>.lines.json of an earlier run again (after a change to the transcript renderer or the judge).
 *   node scripts/sandbox.mjs stop --clean
 * Everything runs on the sandbox's Haiku (low); each scenario's transcript, the verdicts and summary.json land in --out
 * (default <sandbox root>/runs/<stamp>). The baseline file is scripts/scenarios/baseline.json. Exit 1 on a regression or a run that failed.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { readSandbox, sandboxRoot, useSandboxData } from "./harness/env.ts";

const argv = process.argv.slice(2);
const opt = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
const state = readSandbox();
if (!state) { console.error("no sandbox state (start one: node scripts/sandbox.mjs start)"); process.exit(2); }
useSandboxData(state);

const { SCENARIOS } = await import("./harness/scenarios.ts");
const { playScenario } = await import("./harness/driver.ts");
const { renderTranscript, visibleLines } = await import("../src/core/transcript-text.ts");
const { judgeTranscript, compareToBaseline } = await import("../src/agent/subagents/transcript-judge.ts");
const { withFeature } = await import("../src/agent/call-guard.ts");
const { sandboxEngine } = await import("./harness/env.ts");
const { formatTable, formatVerdict } = await import("./harness/report.ts");

const only = opt("only")?.split(",");
const chosen = SCENARIOS.filter((s) => !only || only.includes(s.id));
if (!chosen.length) { console.error(`no such scenario; known: ${SCENARIOS.map((s) => s.id).join(", ")}`); process.exit(2); }
const engine = await sandboxEngine();
if (!engine) { console.error("the sandbox has no model set up for the extractor role"); process.exit(2); }
const out = path.resolve(opt("out") ?? path.join(sandboxRoot(), "runs", new Date().toISOString().replace(/[:.]/g, "-")));
fs.mkdirSync(out, { recursive: true });
const baselineFile = path.resolve(opt("baseline") ?? path.join(import.meta.dirname, "scenarios", "baseline.json"));
const turns = opt("turns") ? Number(opt("turns")) : undefined;

const rows = [];
for (const sc of chosen) {
	console.log(`${sc.id}: ${sc.title}`);
	const rejudge = opt("rejudge");
	const saved = rejudge && fs.existsSync(path.join(rejudge, `${sc.id}.lines.json`)) ? JSON.parse(fs.readFileSync(path.join(rejudge, `${sc.id}.lines.json`), "utf8")) as { chatId: string; ended: string; errors: unknown[]; lines: ReturnType<typeof visibleLines> } : undefined;
	if (rejudge && !saved) { console.log("  no saved transcript; skipped"); continue; }
	const rebuilt = saved ? (() => { try { const f = path.join(state.dataDir, "chats", `${saved.chatId}.json`); return visibleLines((JSON.parse(fs.readFileSync(f, "utf8")) as { messages: unknown[] }).messages); } catch { return saved.lines; } })() : [];
	const played = saved ? { ...saved, lines: rebuilt, turns: rebuilt.filter((l) => l.who === "learner").length } : await playScenario(sc, { state, engine, ...(turns ? { turns } : {}), log: console.log });
	fs.writeFileSync(path.join(out, `${sc.id}.lines.json`), JSON.stringify({ scenario: sc.id, chatId: played.chatId, ended: played.ended, errors: played.errors, lines: played.lines }, null, 1));
	const verdict = played.lines.length
		? await withFeature("transcript-judge", `transcript-judge:${sc.id}`, () => judgeTranscript(renderTranscript(played.lines), { engine }))
		: { questions: [], good: 0, bad: 0, na: 0, skipped: "the session produced no lines" };
	fs.writeFileSync(path.join(out, `${sc.id}.verdict.json`), JSON.stringify(verdict, null, 1));
	console.log(formatVerdict(sc.id, verdict));
	rows.push({ id: sc.id, turns: played.turns, ended: played.ended, errors: played.errors.length, verdict });
}
const now = Object.fromEntries(rows.map((r) => [r.id, r.verdict]));
const baseline = fs.existsSync(baselineFile) ? (JSON.parse(fs.readFileSync(baselineFile, "utf8")) as Record<string, (typeof now)[string]>) : {};
const { regressions, deltas } = compareToBaseline(now, baseline);
console.log(`\n${formatTable(rows, deltas, regressions)}\n\nsaved in ${out}`);
if (argv.includes("--save-baseline")) {
	const judged = Object.fromEntries(Object.entries(now).filter(([, v]) => !v.skipped));
	fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
	fs.writeFileSync(baselineFile, JSON.stringify({ ...baseline, ...judged }, null, 1));
	console.log(`baseline saved: ${baselineFile}`);
}
fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify({ rows, regressions, deltas }, null, 1));
process.exit(regressions.length || rows.some((r) => r.verdict.skipped || r.errors) ? 1 : 0);
