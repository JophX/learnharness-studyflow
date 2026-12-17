/**
 * One learner model (docs/design/one-learner-model.md 4.5; the user, 12 Nov: "I don't want to be stating everywhere where this
 * knowledge is supposed to be used"). A source scan: what the app knows about the learner is read through the model
 * (src/server/learner-model.ts, src/core/learner-model.ts) and written through observe(). Nothing else reads the raw stores.
 *
 * Readers. A file under src/, app/, components/ or lib/ that calls a raw reader or names a raw file fails, unless it is the
 * model, a store (src/store/) or the graph's own engine. OFFENDERS, the files that still read raw stores while they were moved
 * one by one, is empty since migration step 9: the guard is absolute.
 * Writers. recordEvidence( only behind observe(); raw files written only by the stores; every source an observe() call names
 * is in the one source-to-basis table; what is shown outside the app (sources material, studyflow) only through the model's
 * write door, recordShownOutside.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { BASIS_OF_SOURCE } from "../src/core/learner-basis.ts";

const ROOTS = ["src", "app", "components", "lib"];
const RAW_READERS = ["skillStates", "skillRecord", "unitCan", "skillPrior", "readAssessment", "openIssues", "observationLog", "allReviews", "reviewOf", "reviewHeld\\w*", "claimedNotShown", "readFactBook", "tailFacts", "conceptCatalog"];
const RAW_READ = new RegExp(`(?<![\\w.])(?:${RAW_READERS.join("|")})\\(|\\.readNodes\\(|notes\\.jsonl|skills\\.json`);

/** The model and the stores. The graph's engine (extraction, deletion) is the graph store's own code. */
const ALLOWED = (f: string) => f.startsWith("src/store/") || f === "src/server/learner-model.ts" || f === "src/core/learner-model.ts" || f === "src/core/graph.ts" || f === "src/core/graph-deletion.ts";

/** Files that still read raw stores. Empty since migration step 9 (12 Nov 2026): the guard is absolute, and nothing may be added. */
const OFFENDERS: string[] = [];

/** Writers around the door (12 Nov 2026); may only shrink. */
const WRITE_OFFENDERS: string[] = [];

function sources(): { file: string; text: string }[] {
	const out: { file: string; text: string }[] = [];
	const walk = (dir: string) => {
		let entries: fs.Dirent[];
		try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const e of entries) {
			const p = path.join(dir, e.name);
			if (e.isDirectory()) { if (e.name !== "node_modules" && !e.name.startsWith(".")) walk(p); }
			else if (/\.(ts|tsx|mts)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push({ file: p.split(path.sep).join("/"), text: fs.readFileSync(p, "utf8") });
		}
	};
	for (const r of ROOTS) walk(r);
	return out;
}

const FILES = sources();
const readsRaw = (text: string) => RAW_READ.test(text);

describe("the learner model guard", () => {
	it("scans the source tree", () => {
		assert.ok(FILES.length > 100, `only ${FILES.length} files found: run from the repo root`);
	});

	it("no file outside the model and the stores reads a raw store (unless listed as a known offender)", () => {
		const bad = FILES.filter((f) => !ALLOWED(f.file) && !OFFENDERS.includes(f.file) && readsRaw(f.text)).map((f) => f.file);
		assert.deepEqual(bad, [], `read the learner through learnerModel() (src/server/learner-model.ts) instead of the raw stores in: ${bad.join(", ")}`);
	});

	it("the offender list only shrinks: a listed file that no longer reads raw stores must come off it", () => {
		const clean = OFFENDERS.filter((o) => { const f = FILES.find((x) => x.file === o); return !f || !readsRaw(f.text); });
		assert.deepEqual(clean, [], `take these off OFFENDERS in tests/learner-model-guard.test.ts: ${clean.join(", ")}`);
		assert.equal(new Set(OFFENDERS).size, OFFENDERS.length);
		assert.equal(OFFENDERS.length, 0, "the list is empty: every reader goes through learnerModel()");
	});

	it("recordEvidence is called only behind observe()", () => {
		const writes = (f: { text: string }) => /(?<![\w.])recordEvidence\(/.test(f.text);
		const bad = FILES.filter((f) => !["src/store/observe.ts", "src/store/learner.ts", ...WRITE_OFFENDERS].includes(f.file) && writes(f)).map((f) => f.file);
		assert.deepEqual(bad, [], `write through observe() instead of recordEvidence in: ${bad.join(", ")}`);
		const clean = WRITE_OFFENDERS.filter((o) => { const f = FILES.find((x) => x.file === o); return !f || !writes(f); });
		assert.deepEqual(clean, [], `take these off WRITE_OFFENDERS: ${clean.join(", ")}`);
	});

	it("the raw ledger files are written only by the stores", () => {
		const bad = FILES.filter((f) => !f.file.startsWith("src/store/") && /(?:appendFileSync|writeFileSync)\([^)]*(?:observations\.jsonl|skills\.json|LEDGER\(\)|SKILLS\(\))/.test(f.text)).map((f) => f.file);
		assert.deepEqual(bad, []);
	});

	it("every source an observe() call names has a basis in the one table", () => {
		const unknown = new Set<string>();
		for (const f of FILES) {
			for (const m of f.text.matchAll(/(?<![\w.])observe\(\s*(?:\{|[a-zA-Z])/g)) {
				const body = f.text.slice(m.index!, m.index! + 600);
				const src = body.match(/source:\s*"([^"]+)"/)?.[1];
				if (src && !Object.hasOwn(BASIS_OF_SOURCE, src)) unknown.add(`${f.file}: ${src}`);
			}
		}
		assert.deepEqual([...unknown], [], "add the source to BASIS_OF_SOURCE in src/core/learner-basis.ts");
	});

	it("what is shown outside the app is written only through the learner model's write door (recordShownOutside)", () => {
		const bad = new Set<string>();
		for (const f of FILES) {
			if (f.file === "src/server/learner-model.ts" || f.file.startsWith("src/store/")) continue;
			for (const m of f.text.matchAll(/(?<![\w.])observe\(\s*(?:\{|[a-zA-Z])/g)) {
				const body = f.text.slice(m.index!, m.index! + 600);
				if (/source:\s*(?:"(?:material|studyflow)"|[^,\n]*\?\s*"(?:material|studyflow)")/.test(body)) bad.add(f.file);
			}
		}
		assert.deepEqual([...bad], [], "write outside rows with recordShownOutside (src/server/learner-model.ts)");
	});
});
