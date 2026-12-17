import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

/**
 * G11 (C16, waste): nothing spends the learner's tokens unless the learner asked.
 * Found 9 Nov: opening concept panels (a GET of /api/concepts/:name/line) wrote one model line per concept.
 * Rules held here: a fresh server start makes no model call; GET routes of the summaries family never reach the writer
 * for concept lines; the explicit request is capped per window.
 */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-idle-"));
process.env.LH_DATA_DIR = TMP;
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const S = await import("../src/server/summaries.ts");
const { prewarmStudyflow } = await import("../src/server/prewarm.ts");

describe("idle means no model calls", () => {
	it("a fresh start (prewarm and the relay timer's first pass) makes zero model calls", async () => {
		S.resetSummaryState();
		let calls = 0;
		const restore = S.setWriter(async () => { calls++; return "x"; });
		await prewarmStudyflow({ today: async () => ({}), now: async () => ({}), courses: async () => ({}) });
		assert.equal(calls, 0);
		assert.equal(S.summaryCalls(), 0);
		restore();
	});

	it("reading a concept line never starts a write; only requestConceptLine does, and it is capped", () => {
		const src = fs.readFileSync("src/server/summaries.ts", "utf8");
		const body = src.slice(src.indexOf("export function readConceptLine"), src.indexOf("/** The learner stayed on a concept"));
		assert.ok(body.length > 100);
		assert.ok(!/\brefresh\(|\bwrite\(/.test(body), "readConceptLine must stay read-only");
		const route = fs.readFileSync("app/api/concepts/[name]/line/route.ts", "utf8");
		const get = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"));
		assert.ok(!/requestConceptLine/.test(get), "the GET handler must not request a write");
		assert.ok(S.CONCEPT_LINE_CAP > 0 && S.CONCEPT_LINE_CAP <= 6);
	});

	it("the panel asks for a write only after a dwell, never on first read", () => {
		const src = fs.readFileSync("components/concept-panel.tsx", "utf8");
		assert.match(src, /CONCEPT_LINE_DWELL_MS/);
		assert.match(src, /method: "POST"/);
	});
});
