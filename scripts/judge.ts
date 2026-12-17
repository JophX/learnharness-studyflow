/**
 * Judge one study session against the twelve questions (the review notes, appendix C), with one Haiku call.
 *   node node_modules/tsx/dist/cli.mjs scripts/judge.ts <chatId | path/to/chat.json | path/to/lines.json> [--plan runbook.json] [--json]
 * A chat id is read from the SANDBOX's data folder (start it: node scripts/sandbox.mjs start). Output: a table, then (--json) the verdict.
 * The call is bounded (one turn, 30 000 characters of transcript, no retry) and ledgered in <sandbox data>/usage/model-calls.jsonl.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { readSandbox, useSandboxData } from "./harness/env.ts";

const argv = process.argv.slice(2);
const target = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--plan");
const planFile = argv.includes("--plan") ? argv[argv.indexOf("--plan") + 1] : undefined;
if (!target) { console.error("usage: judge.ts <chatId | chat.json | lines.json> [--plan runbook.json] [--json]"); process.exit(2); }
const state = readSandbox();
if (!state) { console.error("no sandbox state (start one: node scripts/sandbox.mjs start)"); process.exit(2); }
useSandboxData(state);

const { visibleLines, renderTranscript } = await import("../src/core/transcript-text.ts");
const { judgeTranscript } = await import("../src/agent/subagents/transcript-judge.ts");
const { withFeature } = await import("../src/agent/call-guard.ts");
const { sandboxEngine } = await import("./harness/env.ts");
const { formatVerdict } = await import("./harness/report.ts");

const file = fs.existsSync(target) ? target : path.join(state.dataDir, "chats", `${target}.json`);
if (!fs.existsSync(file)) { console.error(`no such chat or file: ${target}`); process.exit(2); }
const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { messages?: unknown[]; lines?: { who: string; text: string }[] };
const lines = raw.lines ?? visibleLines(raw.messages ?? []);
const plan = planFile ? fs.readFileSync(planFile, "utf8") : undefined;
const engine = await sandboxEngine();
if (!engine) { console.error("the sandbox has no model set up for the extractor role"); process.exit(2); }
const verdict = await withFeature("transcript-judge", `transcript-judge:${path.basename(file)}`, () => judgeTranscript(renderTranscript(lines as never), { engine, ...(plan ? { plan } : {}) }));
console.log(formatVerdict(path.basename(file), verdict));
if (argv.includes("--json")) console.log(JSON.stringify(verdict, null, 1));
process.exit(verdict.skipped ? 1 : 0);
