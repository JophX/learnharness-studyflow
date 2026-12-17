// Live check of "Read scanned pages": LH_DATA_DIR=<scratch with settings.json> node node_modules/tsx/dist/cli.mjs scripts/probe-transcribe.mts <pdf>
import * as fs from "node:fs";
import * as path from "node:path";
const pdf = process.argv[2]!;
const { addDocument, docSections } = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { startTranscribe, transcribeStatus } = await import("../src/server/library.ts");
const doc = await addDocument({ folder: ensureFolder("Signals"), fileName: path.basename(pdf), bytes: fs.readFileSync(pdf) });
console.log("added", doc.id, doc.notice);
const t0 = Date.now();
console.log("start", startTranscribe(doc.id));
for (;;) {
	await new Promise((r) => setTimeout(r, 3000));
	const s = transcribeStatus(doc.id);
	if (s?.status === "done" || s?.status === "failed") { console.log("status", JSON.stringify(s), "after", Math.round((Date.now() - t0) / 1000), "s"); break; }
	if (Date.now() - t0 > 600_000) { console.log("timeout", JSON.stringify(s)); break; }
}
for (const s of docSections(doc.id)) console.log(`--- p${s.page} scanned=${Boolean(s.scanned)}\n${s.text}`);
process.exit(0);
