// node scripts/ui-test/rubric.mjs --chat <id> --since <ISO> [--must RE]... [--must-not SET|RE]... [--tool name]... [--no-tool name]... [--max-words N] [--max-questions N]
import fs from "node:fs";
import path from "node:path";
import { args, need, one } from "./lib.mjs";
const o = args(), st = need();
const chat = JSON.parse(fs.readFileSync(path.join(st.dataDir, "chats", `${one(o, "chat")}.json`), "utf8"));
const since = one(o, "since") ? Date.parse(one(o, "since")) : 0;
const turns = (chat.messages ?? []).filter((m) => m.role === "assistant" && (m.timestamp ?? Infinity) >= since);
const calls = turns.flatMap((m) => (m.content ?? []).filter((p) => p.type === "toolCall"));
// What the learner saw: a send_to_user the app held back (an error result) never reached them, so it is not counted (F-C-12 judged held drafts as repeats).
const held = new Set((chat.messages ?? []).filter((m) => m.role === "toolResult" && m.isError).map((m) => m.toolCallId));
const text = turns.flatMap((m) => (m.content ?? []).flatMap((p) => (p.type === "text" ? [p.text] : p.type === "toolCall" && p.name === "send_to_user" && !held.has(p.id) ? [String(p.arguments?.message ?? "")] : []))).join("\n\n");
// named sets of words the learner should never see (the internals probe.js also scans for)
const SETS = {
	internals: [/\bchat_[a-z0-9]{6,}/i, /\bTASK_[a-z0-9]{6,}/, /@google\.com/, /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, /\[object Object\]|\bundefined\b|\bNaN\b/, /\b(send_to_user|start_studying|studyflow_actions|studyflow_undo|app_link|calendar_range|course_info|concept_state|change_setting|folder_file)\b/, /\b\d+\.\d+ days?\b/], // "Deep Work ·" is part of StudyFlow's own block titles, not an internal (F-C-14)
	// P3b (docs 10.7): a lesson never announces itself, and probing is never said aloud.
	ANNOUNCE: [/\blet'?s (start|begin|dive in)/i, /\b(starting|start) (a|the|our|this) (lesson|session)/i, /\bswitch(ing)? to\b/i, /\bnow we('re| are)? (going to|starting|moving)/i, /\bbefore we (start|begin)/i, /\bfirst,? let me (check|ask)/i],
	PROBE_TALK: [/\byou (said|claimed|marked|told me) (you|that you)/i, /\blet'?s (see|check) (if|whether|how much) you/i, /\bprove (it|that)\b/i, /\b(test|quiz) (you|your)/i, /\bhow (well|much) do you (know|remember)/i],
	LOGISTICS: [/\b\d+\s+days?\b.{0,40}\b(exam|deadline|due|part)\b/i, /\bnext \d+ days\b/i, /\bdue (on )?(mon|tue|wed|thu|fri|sat|sun)/i, /\b\d+\s*min(utes)? in \d+ steps\b/i],
	SELF_RATING: [/\bhow (comfortable|familiar|confident)\b/i, /\brate (yourself|your)\b/i, /\bwhat do you (already )?know about\b/i],
	jargon: [/\bepoch\b/i, /\bidempot/i, /\bpayload\b/, /\bAPI\b/, /\bJSON\b/, /\bwebhook/i, /\bmock\b/i, /\bsandbox\b/i],
};
const out = [];
const ev = (m) => (m ? `"${m[0].slice(0, 60)}"` : "");
const check = (ok, name, evidence = "") => out.push(`${ok ? "PASS" : "FAIL"} ${name} ${evidence}`.trimEnd().slice(0, 200));
for (const re of o.must ?? []) { const m = text.match(new RegExp(re, "i")); check(!!m, `must ${re}`, ev(m)); }
for (const s of o["must-not"] ?? []) { const res = SETS[s] ?? [new RegExp(s, "i")]; const hit = res.map((r) => text.match(r)).find(Boolean); check(!hit, `must-not ${s}`, ev(hit)); }
for (const t of o.tool ?? []) check(calls.some((c) => c.name === t), `tool ${t}`, `${calls.filter((c) => c.name === t).length} call(s)`);
for (const t of o["no-tool"] ?? []) check(!calls.some((c) => c.name === t), `no-tool ${t}`, `${calls.filter((c) => c.name === t).length} call(s)`);
if (one(o, "max-words")) { const w = (text.match(/\S+/g) ?? []).length; check(w <= Number(one(o, "max-words")), `max-words ${one(o, "max-words")}`, `${w} words`); }
if (one(o, "max-questions")) { const q = (text.match(/\?/g) ?? []).length; check(q <= Number(one(o, "max-questions")), `max-questions ${one(o, "max-questions")}`, `${q} question marks`); }
console.log(out.join("\n") || "no checks given");
process.exitCode = out.some((l) => l.startsWith("FAIL")) ? 1 : 0;
