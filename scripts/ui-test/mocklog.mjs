// node scripts/ui-test/mocklog.mjs [--since ISO] [--action a,b] [--writes] [--dups]
import { args, hms, jsonl, need, one } from "./lib.mjs";
const o = args(), st = need();
const since = one(o, "since") ? Date.parse(one(o, "since")) : 0, acts = one(o, "action") ? String(one(o, "action")).split(",") : null;
const lines = jsonl(st.mockLog).filter((l) => Date.parse(l.at) >= since && (!acts || acts.includes(l.action)) && (!o.writes || l.kind === "write") && (!o.dups || l.dup));
// a delayed request logs twice (delayed, then answered): both are shown, it is counted once
const per = {};
for (const l of lines) {
	console.log(`${hms(l.at)} ${l.action} ${l.kind} ${l.outcome} ${l.status ?? "-"} ${l.ms}ms${l.dup ? " DUP" : ""}`);
	if (l.outcome === "delayed") continue;
	const c = (per[l.action] ??= { applied: 0, notApplied: 0, dup: 0 });
	const applied = l.kind === "write" ? l.status === "success" && (l.outcome === "answered" || l.outcome === "client-gone") : l.outcome === "answered";
	if (applied) c.applied++; else c.notApplied++;
	if (l.dup) c.dup++;
}
console.log(JSON.stringify(per));
