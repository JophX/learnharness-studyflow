// Shared by the ui-test tools: where the running sandbox lives, plus tiny helpers.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
export const ROOT = path.resolve(process.env.LH_SANDBOX_ROOT || path.join(os.tmpdir(), "lh-sandbox"));
export const state = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "state.json"), "utf8")); } catch { return null; } };
export const need = () => { const s = state(); if (!s) { console.error("no sandbox state (start one: node scripts/sandbox.mjs start)"); process.exit(2); } return s; };
export const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
/** --k v --flag  ->  { _: [positional], k: [v], flag: [true] } (repeatable). */
export const args = (argv = process.argv.slice(2)) => {
	const o = { _: [] };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a.startsWith("--")) { const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true; (o[a.slice(2)] ??= []).push(v); } else o._.push(a);
	}
	return o;
};
export const one = (o, k, d) => o[k]?.[0] ?? d;
export const hms = (iso) => new Date(iso).toTimeString().slice(0, 8);
