/**
 * Seeds the learner's memory from the chats that already exist: runs the memory extractor once over every chat, oldest
 * first, so the notes (learner/profile.md) and the history of earlier chats (learner/history.json) start with what the
 * learner has already said. Uses the same extractor, caps, dedupe and ledger as the app (feature "memory:extract" in
 * <data>/usage/model-calls.jsonl).
 *
 *   npx tsx scripts/backfill-learner-memory.ts --data <folder>            DRY RUN: calls the model, prints what it would add, writes nothing
 *   npx tsx scripts/backfill-learner-memory.ts --data <folder> --write    writes the notes, the history and the metadata
 *
 * Options: --max <n> chats to read (default all, at most the day's budget); --only <chatId>.
 * Run it against a COPY of the data first (settings.json, chats/, learner/, courses/ are enough). With no --data it
 * reads LH_DATA_DIR, else ./data. Stop the app first when writing to the real folder (it also writes profile.md).
 */
import * as path from "node:path";

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const value = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

// The data folder is read once, when config loads: set it before anything is imported.
const dataDir = path.resolve(value("data") ?? process.env.LH_DATA_DIR ?? "data");
process.env.LH_DATA_DIR = dataDir;
(process.env as Record<string, string | undefined>).NODE_ENV ??= "production";

async function main() {
	const write = flag("write");
	const { stores } = await import("../src/server/stores.ts");
	const M = await import("../src/server/learner-memory.ts");
	const { memoryNotes } = await import("../src/store/learner-memory.ts");
	const { tailFacts } = await import("../src/store/learner-facts.ts");
	const { similarNote } = await import("../src/core/memory.ts");

	console.log(`[backfill] data: ${dataDir}\n[backfill] mode: ${write ? "WRITE" : "dry run (nothing is written)"}`);
	const only = value("only");
	const max = Number(value("max") ?? Infinity);
	const chats = stores.chatStore.listChats().filter((c) => !c.planner && (!only || c.id === only)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).slice(0, max);
	console.log(`[backfill] ${chats.length} chats, oldest first`);

	const existing = [...memoryNotes(), ...tailFacts().map((f) => f.text)];
	const wouldAdd: string[] = [];
	let read = 0;
	for (const c of chats) {
		const r = await M.extractChat(c.id, new Date(), { dryRun: !write });
		if (!r.ok) { console.log(`\n- ${c.id}  "${c.title}": skipped (${r.why})`); if (/^the model failed/.test(r.why)) { console.log("[backfill] the model is not answering; stopping."); break; } continue; }
		read++;
		console.log(`\n- ${c.id}  "${c.title}"`);
		console.log(`  digest: ${r.digest}`);
		console.log(`  topics: ${r.topics.join(", ") || "-"}`);
		for (const f of r.added) {
			const dup = [...existing, ...wouldAdd].some((n) => similarNote(n, f));
			console.log(`  ${write ? "added" : dup ? "duplicate" : "would add"}: ${f}`);
			if (!write && !dup) wouldAdd.push(f);
		}
		for (const f of r.duplicates) console.log(`  duplicate: ${f}`);
		for (const f of r.full) console.log(`  refused (memory full): ${f}`);
		for (const f of r.evicted) console.log(`  dropped to make room: ${f}`);
		for (const f of r.updated) console.log(`  ${write ? "changed" : "would change"}: ${f}`);
	}
	console.log(`\n[backfill] ${read} chats read. Facts picked up ${write ? "now" : "would be"}: ${write ? tailFacts().length : tailFacts().length + wouldAdd.length} (the always-loaded card is not touched; chats are shown only the few that fit them).`);
	process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
