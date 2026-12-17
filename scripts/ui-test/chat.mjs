// node scripts/ui-test/chat.mjs <chatId|--newest> [--since ISO] [--words]
import fs from "node:fs";
import path from "node:path";
import { args, need, one } from "./lib.mjs";
const o = args(), st = need(), dir = path.join(st.dataDir, "chats");
let id = o._[0];
if (!id) id = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0]?.f.replace(/\.json$/, "");
const chat = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf8"));
const since = one(o, "since") ? Date.parse(one(o, "since")) : 0;
const words = (t) => (String(t).match(/\S+/g) ?? []).length;
const BAD = /error|timeout|timed out|Not done|Not confirmed/i;
const oneLine = (v) => JSON.stringify(v ?? {}).replace(/\s+/g, " ").slice(0, 120);
let n = 0;
for (const m of chat.messages ?? []) {
	if ((m.timestamp ?? Infinity) < since) continue;
	if (m.role === "user") { console.log(`USER: ${String(typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => p.text ?? "").join(" ")).slice(0, 160)}`); continue; }
	if (m.role === "toolResult") { const t = (m.content ?? []).map((p) => p.text ?? "").join(" "); if (BAD.test(t)) console.log(`  RESULT(${m.toolName}): ${t.slice(0, 200)}`); continue; }
	if (m.role !== "assistant") continue;
	n++;
	const visible = [];
	for (const p of m.content ?? []) {
		if (p.type === "toolCall") { console.log(`  TOOL ${p.name} ${oneLine(p.arguments)}`); if (p.name === "send_to_user" && p.arguments?.message) visible.push(String(p.arguments.message)); }
		else if (p.type === "text" && p.text?.trim()) visible.push(p.text);
	}
	const text = visible.join("\n\n");
	console.log(`ASSISTANT #${n}: ${o.words ? `${words(text)} words` : `${text.replace(/\s+/g, " ").slice(0, 300)} [${words(text)} words]`}`);
}
