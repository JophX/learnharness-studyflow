/**
 * The assistant knows how StudyFlow works: every write in StudyFlow's catalog that the assistant may use has a plain line in
 * the primer (what it does, its side effects), and studyflow_actions carries the primer with those lines.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { ACTION_NOTES, REPLANNING, STUDYFLOW_PRIMER } from "../src/server/studyflow-primer.ts";
import { assistantRefusal } from "../src/server/studyflow-relay.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
type CatalogAction = { name: string; aliases: string[]; kind: string; params: string[] };
const catalog = (JSON.parse(fs.readFileSync(path.join(ROOT, "src/server/studyflow-catalog.json"), "utf8")) as { actions: CatalogAction[] }).actions;
const usable = (kind: string) => catalog.filter((a) => a.kind === kind && !assistantRefusal([a.name, ...a.aliases]));

describe("the StudyFlow primer", () => {
	it("every write the assistant may use has a human description", () => {
		const missing = usable("write").map((a) => a.name).filter((n) => !(ACTION_NOTES[n] ?? "").trim());
		assert.deepEqual(missing, [], `write actions without a line in src/server/studyflow-primer.ts: ${missing.join(", ")}`);
	});

	it("every described action exists in StudyFlow's catalog (no stale lines)", () => {
		const names = new Set(catalog.flatMap((a) => [a.name, ...a.aliases]));
		assert.deepEqual(Object.keys(ACTION_NOTES).filter((n) => !names.has(n)), []);
		assert.deepEqual([...REPLANNING].filter((n) => !names.has(n)), []);
	});

	it("covers what the learner asked it to know: replans by itself, the Replan button, statuses, kinds of items", () => {
		assert.match(STUDYFLOW_PRIMER, /replans by itself/i);
		assert.match(STUDYFLOW_PRIMER, /"Replan now"/);
		assert.match(STUDYFLOW_PRIMER, /on_track/); assert.match(STUDYFLOW_PRIMER, /crunch/); assert.match(STUDYFLOW_PRIMER, /infeasible/);
		for (const w of ["event", "study block", "task", "exam", "passport", "Reflections", "Focus"]) assert.match(STUDYFLOW_PRIMER, new RegExp(w, "i"));
		for (const n of REPLANNING) assert.match(ACTION_NOTES[n] ?? "", /Replans/i, `${n} says it replans`);
	});
});
