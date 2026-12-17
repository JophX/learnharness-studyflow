// node scripts/ui-test/ledger.mjs [--since ISO] [--idle-from ISO --idle-to ISO]
import path from "node:path";
import { args, jsonl, need, one } from "./lib.mjs";
const o = args(), st = need();
const rows = jsonl(path.join(st.dataDir, "usage", "model-calls.jsonl"));
const t = (r) => { const v = r.at ?? r.ts ?? r.time ?? r.timestamp; return typeof v === "number" ? v : Date.parse(v ?? "") || 0; };
const since = one(o, "since") ? Date.parse(one(o, "since")) : 0;
if (Number.isNaN(since)) { console.error(`--since "${one(o, "since")}" is not a date; use ISO with a zone (2026-11-09T19:26:00Z) or a local time (2026-11-09T20:26:00)`); process.exit(2); }
const all = rows.filter((r) => !t(r) || t(r) >= since);
// A continuation row (0 tokens, replayed tool step) is not a billed call: counted apart, never in "calls".
const list = all.filter((r) => !r.continuation);
const per = {}, flags = [];
for (const r of all) { const p = (per[r.feature ?? "?"] ??= { calls: 0, continuations: 0, outputTokens: 0 }); if (r.continuation) p.continuations++; else p.calls++; p.outputTokens += Number(r.outputTokens ?? 0); }
for (const r of list) {
	if (r.model && r.model !== "haiku") flags.push(`model ${r.model} on ${r.feature}`);
	if (r.effort && r.effort !== "low") flags.push(`effort ${r.effort} on ${r.feature}`);
}
list.forEach((r, i) => {
	if (r.stop !== "length") return;
	// Any later call in the same session (or, with no session, the same feature), however long after: a length stop ends the run.
	const next = list.slice(i + 1).find((x) => (r.session ? x.session === r.session : x.feature === r.feature) && x.stop !== "refused-after-length");
	if (next) flags.push(`length stop, then another ${next.feature} call ${t(next) && t(r) ? Math.round((t(next) - t(r)) / 1000) + " s later" : "later"} (session ${r.session ?? "?"})`);
});
if (one(o, "idle-from") && one(o, "idle-to")) {
	const a = Date.parse(one(o, "idle-from")), b = Date.parse(one(o, "idle-to"));
	const n = list.filter((r) => t(r) >= a && t(r) <= b).length;
	if (n) flags.push(`${n} call(s) inside the idle window`);
}
console.log(JSON.stringify({ perFeature: per, flags, since: since ? new Date(since).toISOString() : null, totals: { calls: list.length, continuations: all.length - list.length, outputTokens: list.reduce((s, r) => s + Number(r.outputTokens ?? 0), 0) } }, null, 1));
process.exitCode = flags.length ? 1 : 0;
