// Refreshes src/server/studyflow-catalog.json, the snapshot of StudyFlow's action catalog the relay guard
// (tests/studyflow-relay.test.ts) checks the registry against.
//   node scripts/refresh-studyflow-catalog.mjs            from the StudyFlow repo (runs its own describeActions offline)
//   node scripts/refresh-studyflow-catalog.mjs <repo dir>
// Read only: it loads StudyFlow's source files into a sandbox and calls describeActions(); nothing is sent anywhere.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

export const DEFAULT_SF_REPO = "C:/Users/you/OneDrive/Desktop/AppsScript_Project";

/** StudyFlow's catalog as describe_actions serves it, computed from the repo's own tables. */
export function catalogFromRepo(repo = DEFAULT_SF_REPO) {
	const dir = path.join(repo, "scratch_inspect");
	const ctx = vm.createContext({ console: { log() {}, warn() {}, error() {} } });
	for (const f of ["action_catalog_data.js", "module6_triggers.js"]) vm.runInContext(fs.readFileSync(path.join(dir, f), "utf8"), ctx, { filename: f });
	const r = vm.runInContext("describeActions()", ctx);
	return JSON.parse(JSON.stringify(r.actions)).map((a) => ({ name: a.name, aliases: a.aliases, kind: a.kind, params: a.params })).sort((a, b) => a.name.localeCompare(b.name));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isMain) {
	const repo = process.argv[2] ?? DEFAULT_SF_REPO;
	const actions = catalogFromRepo(repo);
	const file = path.resolve(import.meta.dirname, "..", "src", "server", "studyflow-catalog.json");
	fs.writeFileSync(file, JSON.stringify({ source: "describeActions() of the StudyFlow repo", count: actions.length, actions }, null, 1) + "\n");
	const counts = actions.reduce((m, a) => ({ ...m, [a.kind]: (m[a.kind] ?? 0) + 1 }), {});
	console.log(`${actions.length} actions ${JSON.stringify(counts)} -> ${path.relative(process.cwd(), file)}`);
}
