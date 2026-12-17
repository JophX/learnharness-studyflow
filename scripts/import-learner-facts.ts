/**
 * THE IMPORT PATH for facts about the learner that someone already knows (known from long work with them):
 * appends them to the notes (learner/profile.md) through the same gate as every other written fact: cleaned, deduplicated
 * against what is there (exact and by meaning), kept inside the profile's token limit, never written back after the
 * learner removed one. Imported notes are the learner's own from then on: the extractor never drops or rewrites them,
 * and the learner can edit or forget them on the Profile page.
 *
 *   npx tsx scripts/import-learner-facts.ts <file | -> [--data <folder>] [--write]
 *
 * The file is one fact per line (a leading "- " is fine; blank lines and lines starting with # are ignored); "-" reads
 * stdin. Without --write it only reports what would be added and what is already known.
 */
import * as fs from "node:fs";
import * as path from "node:path";

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const value = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const source = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--data");

process.env.LH_DATA_DIR = path.resolve(value("data") ?? process.env.LH_DATA_DIR ?? "data");

async function main() {
	if (!source) { console.error("usage: npx tsx scripts/import-learner-facts.ts <file | -> [--data <folder>] [--write]"); process.exit(2); }
	const { importFacts } = await import("../src/store/learner-memory.ts");
	const text = source === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(source, "utf8");
	const facts = text.split(/\r?\n/).map((l) => l.replace(/^\s*[-*]\s*/, "").trim()).filter((l) => l && !l.startsWith("#"));
	const r = importFacts(facts, { dryRun: !flag("write") });
	console.log(`[import] data: ${process.env.LH_DATA_DIR}  mode: ${flag("write") ? "WRITE" : "dry run"}`);
	for (const f of r.added) console.log(`  ${flag("write") ? "added" : "would add"}: ${f}`);
	for (const f of r.duplicates) console.log(`  already known (or removed by the learner before): ${f}`);
	for (const f of r.full) console.log(`  REFUSED, memory full (shorten or merge notes first): ${f}`);
	for (const f of r.evicted) console.log(`  dropped to make room (an auto-written note): ${f}`);
	process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
