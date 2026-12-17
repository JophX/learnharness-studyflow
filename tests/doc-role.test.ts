/**
 * C03: document roles. Heuristics from names and content alone must get at least 90% of the Reglerteknik folder
 * right (gold labels), never a wrong guess (the rest is marked unsure), and a faux model settles only the unsure ones.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-role-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { guessRole, DOC_ROLES } = await import("../src/core/doc-role.ts");
const { classifyUnsureRoles, roleSuggestions } = await import("../src/server/doc-roles.ts");

const gold = JSON.parse(fs.readFileSync("tests/fixtures/semester-gold/reglerteknik-gold.json", "utf8")) as { roles: Record<string, string> };
const DIRS = [path.join("tests", "fixtures", "semester", "Reglerteknik"), path.join("tests", "fixtures", "semester-extra", "Reglerteknik")];
const fileOf = (name: string) => path.join(DIRS.find((d) => fs.existsSync(path.join(d, name)))!, name);
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const folder = ensureFolder("Reglerteknik");
const added = new Map<string, Awaited<ReturnType<typeof library.addDocument>>>();

describe("heuristic roles on the Reglerteknik folder", () => {
	it("gets at least 90% right, none wrong, the rest unsure", async () => {
		let right = 0;
		const wrong: string[] = [];
		for (const [name, want] of Object.entries(gold.roles)) {
			const doc = await library.addDocument({ folder, fileName: name, bytes: fs.readFileSync(fileOf(name)) });
			added.set(name, doc);
			if (doc.role === want) right++;
			else if (doc.role) wrong.push(`${name}: ${doc.role} (${doc.roleBy}) not ${want}`);
			else assert.equal(doc.roleUnsure, true, name);
		}
		assert.deepEqual(wrong, []);
		assert.ok(right / Object.keys(gold.roles).length >= 0.9, `${right} right`);
	});
	it("reads the content when the name says nothing", async () => {
		const cases: [string, string][] = [["Tentamen 2023-01-14.pdf", "old_exam"], ["Tenta 2024-01-12 Lösningar.pdf", "exam_solutions"], ["Canvas - Uppgifter och examination.html", "web_page"]];
		for (const [name, want] of cases) {
			const doc = added.get(name)!;
			const g = guessRole({ title: "Scan 0042", fileName: "scan0042" + path.extname(name), kind: doc.kind, sections: library.docSections(doc.id) });
			assert.equal(g.role, want, `${name}: ${g.reason}`);
			if (doc.kind !== "html") assert.equal(g.by, "content");
		}
	});
	it("an unreadable name and an unrelated text is unsure, not a guess", () => {
		const g = guessRole({ title: "Anteckning", fileName: "Anteckning.txt", kind: "txt", sections: [{ title: "x", text: "Köpa mjölk och ringa tandläkaren." }] });
		assert.equal(g.role, null);
		assert.equal(g.unsure, true);
	});
});

describe("the model settles only the unsure ones", () => {
	it("sets its answer as model-made, leaves the heuristic and your own roles alone", async () => {
		const unsure = await library.addDocument({ folder, fileName: "Anteckning.txt", bytes: new TextEncoder().encode("Köpa mjölk. Prata med Eva om hur man räknar ut betygsgränser för tentan.") });
		assert.equal(unsure.roleUnsure, true);
		const edited = library.updateDoc(added.get("RT1101 Formelsamling.md")!.id, { role: "exercise" })!;
		assert.equal(edited.role, "exercise");
		assert.equal(edited.roleBy, "you");
		const faux = createFauxCore({});
		const seen: string[] = [];
		faux.setResponses([
			(ctx: { messages: unknown[] }) => {
				seen.push(JSON.stringify(ctx.messages));
				return fauxAssistantMessage([fauxToolCall("submit_roles", { roles: [{ id: unsure.id, role: "lecture_notes" }] }, { id: "r1" })], { stopReason: "toolUse" });
			},
			fauxAssistantMessage("done"),
		]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const out = await classifyUnsureRoles(folder, engine);
		// The unsure one, and the ones a name called an assignment or exercise (a name cannot say whose they are), are sent; a settled one is not.
		const provisional = [...added.values()].filter((x) => x.roleBy === "name" && (x.role === "assignment_instructions" || x.role === "exercise") && x.id !== edited.id);
		assert.equal(out.asked, 1 + provisional.length);
		assert.equal(seen.length, 1);
		assert.ok(seen[0]!.includes(unsure.id));
		for (const x of provisional) assert.ok(seen[0]!.includes(x.id), `${x.title} not sent`);
		assert.ok(!seen[0]!.includes(added.get("RT1101 Kurs-PM.docx")!.id), "only unsure documents are sent");
		const d = library.getDoc(unsure.id)!;
		assert.equal([d.role, d.roleBy].join(), "lecture_notes,model");
		assert.equal(d.roleAsked, 2, "looked at under the current role list");
		// What the model left out keeps the role its name gave, and is not asked again under the same list.
		for (const x of provisional) assert.equal(library.getDoc(x.id)!.role, x.role);
		assert.equal((await classifyUnsureRoles(folder, engine)).asked, 0);
		assert.equal(library.getDoc(added.get("RT1101 Formelsamling.md")!.id)!.role, "exercise");
		assert.ok((DOC_ROLES as readonly string[]).includes("old_exam"));
	});
});

describe("a long prose document is never slides (the Prestanda compendium)", () => {
	const prose = (pages: number, words: number) => Array.from({ length: pages }, (_, i) => ({ title: `Sida ${i + 1}`, text: Array.from({ length: words }, (_, j) => `ord${j}`).join(" ") }));
	const deck = (pages: number) => Array.from({ length: pages }, (_, i) => ({ title: `Slide ${i + 1}`, text: "Cache\n- hit\n- miss\n- latency 4 cycles" }));
	it("174 pages of paragraphs is lecture notes even when the name says slides", () => {
		const g = guessRole({ title: "Prestanda slides", fileName: "Prestanda slides.pdf", kind: "pdf", sections: prose(174, 300) });
		assert.equal(g.role, "lecture_notes");
		assert.match(g.reason, /prose/);
	});
	it("a compendium named with 'bilder' is still a compendium", () => {
		assert.equal(guessRole({ title: "Kompendium bilder", fileName: "Kompendium bilder.pdf", kind: "pdf", sections: prose(10, 300) }).role, "lecture_notes");
	});
	it("a real deck stays slides", () => {
		assert.equal(guessRole({ title: "F3 slides", fileName: "F3 slides.pdf", kind: "pdf", sections: deck(40) }).role, "lecture_slides");
	});
	it("the second look rejects slides on prose and a quote that is not in the document", async () => {
		const { roleContradiction } = await import("../src/core/doc-role.ts");
		const doc = { title: "Scan", fileName: "scan.pdf", kind: "pdf", sections: prose(174, 300) };
		assert.match(roleContradiction("lecture_slides", "looks like slides", doc, "")!, /running prose/);
		assert.equal(roleContradiction("lecture_notes", "full paragraphs", doc, ""), null);
		const small = { title: "Anteckning", fileName: "a.txt", kind: "txt", sections: [{ title: "x", text: "Tentamen 2024-01-12" }] };
		assert.match(roleContradiction("old_exam", 'opens with "Kompendium i prestanda"', small, "Tentamen 2024-01-12")!, /not in the document/);
		assert.equal(roleContradiction("old_exam", 'opens with "Tentamen 2024-01-12"', small, "Tentamen 2024-01-12"), null);
	});
	it("a real quote is found despite a line-end hyphen, curly quotes, case and an ellipsis", async () => {
		const { roleContradiction } = await import("../src/core/doc-role.ts");
		const text = "Abstract— During the last decade, incremental sampling-based\n\nmotion planning algorithms, such as the Rapidly-exploring Ran-\n\ndom Trees (RRTs), have been shown";
		const paper = { title: "Compendia/Karaman_Frazzoli_RRT", fileName: "Karaman_Frazzoli_RRT.pdf", kind: "pdf", sections: [{ title: "x", text }] };
		assert.equal(roleContradiction("reading", "“Rapidly-exploring Random Trees” and \"abstract...sampling-based motion planning\"", paper, text), null);
		assert.match(roleContradiction("reading", 'says "Kalman filter"', paper, text)!, /not in the document/);
	});
	it("a model answer the checker contradicts is not saved; a grounded one is, with its reason", async () => {
		const a = await library.addDocument({ folder, fileName: "Skanning-a.txt", bytes: new TextEncoder().encode(Array.from({ length: 400 }, () => "Prestanda handlar om hur snabbt ett system svarar. ").join("\n\n")) });
		const b = await library.addDocument({ folder, fileName: "Skanning-b.txt", bytes: new TextEncoder().encode("Tentamen i prestanda. Totalt 100 poäng. 1. (10 p) Förklara cache.") });
		const faux = createFauxCore({});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("submit_roles", { roles: [{ id: a.id, role: "lecture_notes", reason: 'invented "Kompendium i datorarkitektur" heading' }, { id: b.id, role: "old_exam", reason: 'Starts "Tentamen i prestanda" with "Totalt 100 poäng".' }] }, { id: "r2" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		await classifyUnsureRoles(folder, engine);
		assert.equal(library.getDoc(a.id)!.role, undefined);
		assert.equal(library.getDoc(b.id)!.role, "old_exam");
		assert.match(library.getDoc(b.id)!.roleReason ?? "", /Tentamen i prestanda/);
	});
});

describe("sorting always says something", () => {
	it("course evaluations and articles have a role, and a role you set is offered a change, never overwritten", async () => {
		assert.equal(guessRole({ title: "Course_valuation_MR_2024", fileName: "Course_valuation_MR_2024.pdf", kind: "pdf", sections: [] }).role, "other");
		assert.ok((DOC_ROLES as readonly string[]).includes("reading") && (DOC_ROLES as readonly string[]).includes("other"));
		const f = ensureFolder("Sorting");
		const doc = await library.addDocument({ folder: f, fileName: "compendium.md", bytes: Buffer.from("# Kompendium\n\n" + "Text som undervisar. ".repeat(50)) });
		library.updateDoc(doc.id, { role: "lecture_slides" });
		const out = await classifyUnsureRoles(f);
		assert.equal(out.asked, 0);
		assert.equal(out.kept, 1);
		assert.equal(library.getDoc(doc.id)!.role, "lecture_slides");
		assert.deepEqual(out.suggest.map((s) => [s.id, s.from, s.to]), [[doc.id, "lecture_slides", "lecture_notes"]]);
		assert.equal(roleSuggestions(f).length, 1);
	});
});
