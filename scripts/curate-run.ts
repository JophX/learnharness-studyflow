// One curation mode from the command line, the same code the /api/concepts/curate route runs.
// Usage: npx tsx scripts/curate-run.ts <mode> [--run]   (modes: gloss english quality rename homonyms dedupe embed tree links; without --run: only counts the prompts)
import { planPrompts, runCuration as runConceptCuration, type CurationMode } from "../src/server/concept-curation.ts";
const mode = process.argv[2] as CurationMode;
if (!mode) throw new Error("Usage: npx tsx scripts/curate-run.ts <mode> [--run]");
if (!process.argv.includes("--run")) console.log(mode, "prompts", planPrompts(mode).length);
else console.log(JSON.stringify(await runConceptCuration(mode, {})));
