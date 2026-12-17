/**
 * What a learner says about any course, in any chat, lands on THAT course's ideas as said, never as shown (user feedback, 12 Nov, in the
 * Computer Graphics check, of MATRIS: "that course, I'm actually getting a 5, but honestly, it's a 3 ... I do understand very well.
 * All these different ways to calculate matrices. Just when it comes to like the error analysis part, I'm really fuzzy about").
 * Before, the prober's claims were matched to the check's own course only, and mind_note in a check wrote nothing.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-said-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const write = (rel: string, v: unknown) => { const f = path.join(PATHS.data, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const course = (slug: string, title: string, skills: { id: string; name: string }[], name?: string) => {
	write(`courses/${slug}.json`, { title, ...(name ? { name } : {}), studyflowCode: title, studyflowCourse: title });
	write(`exams/${slug}/skill-map.json`, { version: 1, folder: slug, draft: false, updatedAt: "now", skills: skills.map((s) => ({ ...s, description: "", prerequisites: [], sources: [] })) });
};
course("matris", "MATRIS", [{ id: "lu", name: "LU factorization" }, { id: "condition-number", name: "Error analysis: the condition number" }]);
course("cg", "CG", [{ id: "transform-matrices", name: "Construct translation, scaling and rotation matrices" }, { id: "matrix-routines-impl", name: "Implement 4x4 matrix and vector routines" }], "Computer Graphics");

const { learnerModel } = await import("../src/server/learner-model.ts");
const { probeNextTool } = await import("../src/agent/tools/probe.ts");
const { mindTools } = await import("../src/agent/tools/mind.ts");
const { observationLog } = await import("../src/store/observe.ts");

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]!.text);

describe("said about another course, kept on that course", () => {
	it("probe_next in the CG check: a claim with course MATRIS lands on MATRIS's ideas as said; CG's units get nothing", async () => {
		const tool = probeNextTool({ folder: "cg", sessions: () => [], messages: () => [] }).probe_next!;
		const out = text(await tool.execute("t1", { claims: [{ unit: "MATRIS", level: "explain", course: "MATRIS" }, { unit: "error analysis: the condition number", level: "recall", course: "MATRIS" }] } as never));
		assert.match(out, /keptElsewhere/);
		const m = learnerModel();
		for (const id of ["lu", "condition-number"]) {
			const k = m.unit("matris", id);
			assert.equal(k.level, "claim", `${id}: ${k.why}`);
			assert.equal(k.shown, undefined, "said, never shown");
		}
		assert.equal(m.unit("matris", "condition-number").said[0]!.level < m.unit("matris", "lu").said[0]!.level, true, "the fuzzy part is the lower claim");
		for (const id of ["transform-matrices", "matrix-routines-impl"]) assert.equal(m.unit("cg", id).said.length, 0, `${id} of CG got nothing`);
	});

	it("a course no folder matches is refused, with their courses, and nothing is written", async () => {
		const before = observationLog().length;
		const tool = probeNextTool({ folder: "cg", sessions: () => [], messages: () => [] }).probe_next!;
		const out = text(await tool.execute("t2", { claims: [{ unit: "statistics", level: "apply", course: "Statistics 101" }] } as never));
		assert.match(out, /claimsRefused/);
		assert.match(out, /MATRIS/);
		assert.equal(observationLog().length, before);
	});

	it("mind_note in a CG check chat, with course MATRIS: their words land on MATRIS as said; nothing on CG, no judged row", async () => {
		fs.rmSync(path.join(PATHS.data, "learner"), { recursive: true, force: true });
		const chat = { id: "c1", folder: "cg", purpose: "course-probe", messages: [{ role: "assistant", content: [{ type: "text", text: "How did matrix computations go?" }] }, { role: "user", content: "that course, I'm actually getting a 5, but honestly, it's a 3. I do understand very well. Just the error analysis part I'm really fuzzy about." }] };
		const store = { getChat: () => chat, listChats: () => [], setFolder: () => {}, patchChat: () => {}, renameChat: () => {} };
		const tools = mindTools({ chatId: "c1", chatStore: store as never });
		const out = text(await tools.mind_note!.execute("n1", {
			kind: "known", said: "that course, I'm actually getting a 5, but honestly, it's a 3. I do understand very well. Just the error analysis part I'm really fuzzy about.",
			means: "Strong on MATRIS's methods by their own word, fuzzy on its error analysis.", concepts: "MATRIS, error analysis", topic: "Matrix Computations", shaky: "error analysis", course: "MATRIS",
		} as never));
		assert.match(out, /about MATRIS/);
		const m = learnerModel();
		assert.equal(m.unit("matris", "lu").level, "claim", m.unit("matris", "lu").why);
		assert.equal(m.unit("cg", "matrix-routines-impl").said.length, 0);
		const rows = observationLog();
		assert.ok(rows.length > 0);
		assert.ok(rows.every((r) => r.source === "self-report"), `only claims: ${rows.map((r) => r.source).join(", ")}`);
		assert.ok(rows.every((r) => r.targets.every((t) => t.folder !== "cg")), "nothing on CG");
	});
});
