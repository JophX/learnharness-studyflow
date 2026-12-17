// Read-only: where does one chat's token use go? Per model call the context size, per tool result its size (chars/4),
// ranked, and the tool results (and tool-call arguments) that repeat identical or near-identical blocks.
// Usage: node node_modules/tsx/dist/cli.mjs scripts/token-audit.mts <chatId> [top=15]
import * as fs from "node:fs";
import * as path from "node:path";
const id = process.argv[2];
const top = Number(process.argv[3] ?? 15);
if (!id) { console.error("usage: token-audit <chatId> [top]"); process.exit(2); }
const file = path.join(process.cwd(), "data", "chats", id.endsWith(".json") ? id : `${id}.json`);
const chat = JSON.parse(fs.readFileSync(file, "utf8"));
const msgs: any[] = chat.messages ?? [];
const tok = (s: string) => Math.ceil(s.length / 4);
const textOf = (c: any): string => typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p?.text ?? JSON.stringify(p)).join("\n") : JSON.stringify(c ?? "");

console.log(`# ${chat.title ?? id} · ${msgs.length} messages · ${(chat.turns ?? []).length} turns`);
// 1. per model call context
const calls: { i: number; ctx: number; out: number; read: number; write: number }[] = [];
msgs.forEach((m, i) => { const u = m.usage; if (m.role === "assistant" && u && (u.input || u.cacheRead || u.cacheWrite || u.output)) calls.push({ i, ctx: (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0), out: u.output ?? 0, read: u.cacheRead ?? 0, write: u.cacheWrite ?? 0 }); });
const sum = (k: "read" | "write" | "out") => calls.reduce((a, c) => a + c[k], 0);
console.log(`\n## Model calls: ${calls.length} · cacheRead ${sum("read")} · cacheWrite ${sum("write")} · output ${sum("out")}`);
console.log("msg#  context  (+delta)  out");
let prev = 0;
for (const c of calls) { console.log(`${String(c.i).padStart(4)}  ${String(c.ctx).padStart(7)}  ${(c.ctx - prev >= 0 ? "+" : "") + (c.ctx - prev)}`.padEnd(30) + c.out); prev = c.ctx; }
// 2. tool results ranked
type R = { i: number; name: string; tokens: number; text: string };
const results: R[] = [];
msgs.forEach((m, i) => { if (m.role === "toolResult") { const t = textOf(m.content); results.push({ i, name: m.toolName ?? "?", tokens: tok(t), text: t }); } });
const byTool = new Map<string, { n: number; tokens: number; max: number }>();
for (const r of results) { const b = byTool.get(r.name) ?? { n: 0, tokens: 0, max: 0 }; b.n++; b.tokens += r.tokens; b.max = Math.max(b.max, r.tokens); byTool.set(r.name, b); }
console.log(`\n## Tool results by tool (tokens = chars/4; each is resent on every later call until compaction)`);
for (const [n, b] of [...byTool].sort((a, b) => b[1].tokens - a[1].tokens)) console.log(`${n.padEnd(28)} n=${String(b.n).padStart(3)} total=${String(b.tokens).padStart(6)} max=${b.max}`);
console.log(`\n## Largest ${top} tool results`);
for (const r of [...results].sort((a, b) => b.tokens - a.tokens).slice(0, top)) console.log(`msg ${String(r.i).padStart(4)} ${r.name.padEnd(24)} ${String(r.tokens).padStart(6)} tok  ${r.text.slice(0, 70).replace(/\s+/g, " ")}`);
const sizes = results.map((r) => r.tokens).sort((a, b) => a - b);
const q = (p: number) => sizes[Math.min(sizes.length - 1, Math.floor(p * sizes.length))] ?? 0;
console.log(`distribution (tokens): p50=${q(.5)} p90=${q(.9)} p99=${q(.99)} max=${sizes.at(-1) ?? 0}`);
// 3. tool-call arguments ranked (the model's own writes ride the context too)
const args: R[] = [];
msgs.forEach((m, i) => { if (m.role === "assistant" && Array.isArray(m.content)) for (const p of m.content) if (p?.type === "toolCall") { const t = JSON.stringify(p.arguments ?? {}); args.push({ i, name: p.name, tokens: tok(t), text: t }); } });
const argBy = new Map<string, { n: number; tokens: number }>();
for (const a of args) { const b = argBy.get(a.name) ?? { n: 0, tokens: 0 }; b.n++; b.tokens += a.tokens; argBy.set(a.name, b); }
console.log(`\n## Tool-call arguments by tool`);
for (const [n, b] of [...argBy].sort((a, b) => b[1].tokens - a[1].tokens).slice(0, 8)) console.log(`${n.padEnd(28)} n=${String(b.n).padStart(3)} total=${b.tokens}`);
// 4. repeated blocks: paragraphs (>=200 chars) appearing in 2+ tool results
const seen = new Map<string, { count: number; msgs: number[]; chars: number; tool: string }>();
for (const r of results) {
	const blocks = new Set(r.text.split(String.raw`\n`).join("\n").split(/\n{2,}|\n(?=#{2})/).map((b) => b.trim()).filter((b) => b.length >= 200));
	for (const b of blocks) { const e = seen.get(b) ?? { count: 0, msgs: [], chars: b.length, tool: r.name }; e.count++; e.msgs.push(r.i); seen.set(b, e); }
}
const reps = [...seen].filter(([, e]) => e.count > 1).sort((a, b) => b[1].chars * (b[1].count - 1) - a[1].chars * (a[1].count - 1));
const wasted = reps.reduce((a, [, e]) => a + tok("x".repeat(e.chars)) * (e.count - 1), 0);
console.log(`\n## Repeated blocks across tool results: ${reps.length} blocks, ~${wasted} duplicate tokens`);
for (const [b, e] of reps.slice(0, 6)) console.log(`${e.tool} x${e.count} ~${tok(b)} tok each (msgs ${e.msgs.slice(0, 5).join(",")}…): ${b.slice(0, 80).replace(/\s+/g, " ")}`);
// 5. specific fat args: quiz correctAnswer etc.
const caKey = /correctAnswer|rubric|answer/i;
let ca = 0; for (const a of args) { try { const o = JSON.parse(a.text); const walk = (v: any, k = ""): void => { if (v && typeof v === "object") for (const [kk, vv] of Object.entries(v)) walk(vv, kk); else if (caKey.test(k) && typeof v === "string") ca += tok(v); }; walk(o); } catch { /* skip */ } }
console.log(`\nanswer/rubric-like string args total ~${ca} tokens`);
