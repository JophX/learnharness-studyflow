/**
 * A whole fake semester, end to end: three courses of real-looking documents (Swedish Reglerteknik,
 * English Machine Learning and Probability and Statistics; lectures as PDF and PPTX, course PMs and
 * exercise sheets as DOCX, a formula sheet and own notes as Markdown) in tests/fixtures/semester,
 * made by scripts/make-fake-semester.py, and a StudyFlow that schedules them (the mock's "semester"
 * scenario, which keeps state: logged minutes lower the remaining hours, a done step completes the task).
 *
 * The loop: StudyFlow schedules work -> the harness picks it up in the right folder -> you study there
 * (search, concepts across courses, Swedish beside English) -> progress syncs back -> StudyFlow shows it.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// Its own data folder, always: the suite's shared throwaway folder holds the other tests' documents and
// StudyFlow address, and this test imports a whole semester and connects StudyFlow.
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-semester-"));
process.env.LH_DATA_DIR = DATA;

const library = await import("../src/store/library.ts");
const { ensureFolder, updateFolderMeta, getFolder } = await import("../src/store/folders.ts");
const { searchLibrary } = await import("../src/server/library-search.ts");
const sf = await import("../src/server/studyflow.ts");
const { startMock, SEMESTER } = await import("../scripts/mock-studyflow.mjs");

const SEM = path.join(import.meta.dirname, "fixtures", "semester");
const COURSE_OF: Record<string, string> = { Reglerteknik: "RT1101", "Machine Learning": "ML2301", "Probability and Statistics": "MS1402" };

/** Retention follows evidence: the learner has shown (two right answers, a month ago) that they hold these concepts, so they are due. */
async function holdByEvidence(names: Iterable<string>, daysAgo = 30): Promise<void> {
	const { observe } = await import("../src/store/observe.ts");
	await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
	const at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
	for (const name of names) for (const n of [1, 2]) observe({ at, item: `held-${name}-${n}`, source: "probe", correct: true, targets: [{ folder: "@concept", unit: name, role: "primary", weight: 1 }] });
}

describe("a fake semester, end to end", () => {
	const slugs: Record<string, string> = {};
	let mock: Awaited<ReturnType<typeof startMock>>;

	before(async () => {
		mock = await startMock(0, { scenario: "semester" });
	});
	after(async () => {
		await mock.close();
		fs.rmSync(DATA, { recursive: true, force: true });
	});

	it("imports all 21 course documents, Swedish as Swedish and English as English, with text in every one", async () => {
		const courses = fs.readdirSync(SEM).sort();
		assert.deepEqual(courses, Object.keys(COURSE_OF).sort());
		for (const course of courses) {
			slugs[course] = ensureFolder(course);
			for (const f of fs.readdirSync(path.join(SEM, course))) {
				const d = await library.addDocument({ folder: slugs[course]!, fileName: f, bytes: fs.readFileSync(path.join(SEM, course, f)) });
				assert.equal(d.lang, course === "Reglerteknik" ? "sv" : "en", f);
				assert.ok(d.words > 150, `${f}: ${d.words} words`);
				assert.equal(d.notice, undefined, `${f}: ${d.notice}`);
			}
		}
		assert.equal(library.listDocs().length, 21);
		(await import("./judge-shared.ts")).judgeSharedSame();
		// Formulas keep their superscripts: "ω0²", not "ω02" (NFKC flattened them, found 5 Nov).
		const formulas = library.docSections(library.listDocs().find((d) => d.title.includes("Formelsamling"))!.id).map((x) => x.text).join(" ");
		assert.match(formulas, /ω0²/);
		assert.doesNotMatch(formulas, /ω02/);
		// Page furniture is not text: the slide footer "ML2301 Lecture 3 - … Slide 1/9" and "RT1101 Övning 1 - … 1 / 4".
		for (const d of library.listDocs().filter((x) => x.ext === "pdf")) {
			for (const sec of library.docSections(d.id)) assert.doesNotMatch(sec.text, /Slide \d+\/\d+|\d+ \/ \d+\s*$/m, `${d.title} p. ${sec.page}`);
		}
		assert.deepEqual(library.dropRunningLines(["# A\ntext one\nCourse X 1 / 3", "more\nCourse X 2 / 3", "end\nCourse X 3 / 3"]), ["# A\ntext one", "more", "end"]);
		assert.deepEqual(library.dropRunningLines(["a\nsame", "b\nsame"]), ["a\nsame", "b\nsame"], "two pages are too few to tell");
		assert.equal(library.clean("ﬁxed x₀ + s² ½"), "fixed x₀ + s² ½", "ligatures still unfold");
		const kinds = new Set(library.listDocs().map((d) => d.fileName?.split(".").pop()));
		assert.deepEqual([...kinds].sort(), ["docx", "md", "pdf", "pptx"]);
	});

	it("finds the ideas the courses share, and the Swedish names beside the English ones", () => {
		const lc = library.libraryConcepts();
		const docs = new Map(library.listDocs().map((d) => [d.id, d.folder]));
		const folders = (name: string) => {
			const c = lc.concepts.find((x) => x.name === name);
			return new Set(c?.occurrences.map((o) => docs.get(o.doc)) ?? []);
		};
		for (const name of ["maximum likelihood", "bayes' theorem", "covariance matrix", "normal distribution", "mean squared error", "central limit theorem"]) {
			assert.ok(folders(name).size >= 2, `${name} bridges ML and statistics: ${[...folders(name)]}`);
		}
		assert.equal(folders("eigenvalue").size, 3, "eigenvalue is in all three courses (egenvärdena in Reglerteknik)");

		const same = new Set(lc.links.filter((l) => l.type === "same-as").map((l) => `${l.a}=${l.b}`));
		for (const pair of ["återkoppling=feedback", "överföringsfunktion=transfer function", "stationärt fel=steady state error", "börvärde=reference", "störning=disturbance", "egenfrekvensen=natural frequency", "statiska förstärkningen=static gain", "stegsvar=step response", "laplacetransform=laplace transform"]) {
			assert.ok(same.has(pair), `${pair} in ${[...same].join(" | ")}`);
		}
		// Glosses that pair the wrong words (measured before the fix: fel=steady state error, procent=saturation).
		for (const wrong of ["fel=steady state error", "procent=saturation", "delar=proportional part", "matris=systemmatrisen", "stabilt=asymptotically stable", "integral=clamping"]) {
			assert.ok(!same.has(wrong), wrong);
		}
	});

	it("treats the same idea under two names as one node: never a prerequisite of its own translation, no doubled links", () => {
		const { links } = library.libraryConcepts();
		const twin = new Map<string, string>();
		for (const l of links) if (l.type === "same-as") { twin.set(l.a, l.b); twin.set(l.b, l.a); }
		const other = links.filter((l) => l.type !== "same-as");
		// Measured before the fix: återkoppling > feedback, överföringsfunktion > transfer function, laplacetransform > laplace transform.
		for (const l of other) assert.notEqual(twin.get(l.a), l.b, `${l.type}: ${l.a} > ${l.b}`);
		const seen = new Set<string>();
		for (const l of other) {
			const key = `${twin.get(l.a) && twin.get(l.a)! < l.a ? twin.get(l.a) : l.a}>${twin.get(l.b) && twin.get(l.b)! < l.b ? twin.get(l.b) : l.b}:${l.type}`;
			assert.ok(!seen.has(key), `said twice: ${key}`);
			seen.add(key);
		}
	});

	it("prerequisites from the text hold up against a hand-labelled gold set (precision >= 62%, recall >= 25%)", () => {
		// tests/fixtures/semester-gold/prerequisites.json: 141 pairs judged by hand, plus every pair the methods
		// compared in round five predicted (pooled). Measured 5 Nov: RefD over sections with the course
		// sequence check, 64% precision, 26% recall; Liang et al.'s tf-idf RefD 12%, textbook order plus
		// definition site 14%, a logistic model over all features 21-25%. Then 35/56 (62.5%): document titles
		// count, which finds "regularization" and one wrong pair with it. Most wrong pairs are hubs (variance,
		// pol, sum); capping a prerequisite's links measured higher precision but lower F0.5.
		const gold = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "semester-gold", "prerequisites.json"), "utf8")) as { positive: [string, string][]; ambiguous: [string, string][] };
		const { links } = library.libraryConcepts();
		const parent = new Map<string, string>();
		const find = (x: string): string => { while (parent.has(x) && parent.get(x) !== x) x = parent.get(x)!; return x; };
		for (const l of links) if (l.type === "same-as") { const a = find(l.a), b = find(l.b); if (a !== b) parent.set(b, a); }
		const contains = (a: string, b: string) => ` ${b} `.includes(` ${a} `) || ` ${a} `.includes(` ${b} `);
		const key = (a: string, b: string) => `${find(a)}>${find(b)}`;
		const pos = new Set(gold.positive.filter(([a, b]) => !contains(a, b)).map(([a, b]) => key(a, b)));
		const amb = new Set(gold.ambiguous.map(([a, b]) => key(a, b)));
		const pred = new Set(links.filter((l) => l.type === "prerequisite" && !contains(l.a, l.b)).map((l) => key(l.a, l.b)).filter((k) => !amb.has(k)));
		const tp = [...pred].filter((k) => pos.has(k)).length;
		assert.ok(tp / pred.size >= 0.62, `precision ${tp}/${pred.size}: wrong ${[...pred].filter((k) => !pos.has(k)).join(", ")}`);
		assert.ok(tp / pos.size >= 0.25, `recall ${tp}/${pos.size}`);
	});

	it("keeps a PDF's exponents and indices: 1/s², e^(-st), ω₀², not 1/s2, e-st, ω02", () => {
		const text = (title: string) => library.docSections(library.listDocs().find((d) => d.title === title)!.id).map((s) => s.text).join("\n");
		const f2 = text("RT1101 F2 - Laplacetransform och överföringsfunktioner");
		for (const s of ["1/s²", "e^(-st)", "ω/(s² + ω²)", "(1/2)e^(-2t)", "G(s) = 1/(s² + 3s + 2)"]) assert.ok(f2.includes(s), s);
		assert.doesNotMatch(f2, /1\/s2\b|e-st/);
		const f3 = text("RT1101 F3 - Stabilitet och poler");
		for (const s of ["G(s) = ω₀² / (s² + 2ζω₀s + ω₀²)", "A)⁻¹B", "e^(-0,5t)"]) assert.ok(f3.includes(s), s);
	});

	it("an inferred 'needs' says it is inferred, and the path shows it as 'often used with'", async () => {
		const { links } = library.libraryConcepts();
		const refd = links.filter((l) => l.how.startsWith("Your pages on"));
		assert.ok(refd.length > 10);
		assert.ok(refd.every((l) => l.evidence === "statistical"));
		// Stated links are not marked: "built on" (in the name, given no reason: a sentence repeating the name is filler, 04266f7), a gloss, a contrast in the text.
		assert.ok(links.some((l) => l.type === "prerequisite" && l.how === "" && !l.evidence));
		assert.ok(links.filter((l) => l.type === "same-as" || l.type === "contrast").every((l) => !l.evidence));
		const { learningPath } = await import("../src/server/library.ts");
		const whys = ["logistic regression", "gradient descent", "överföringsfunktion", "stabilitet"].flatMap((n) => learningPath(n)?.steps.map((s) => s.why) ?? []).filter((w) => w !== null);
		assert.ok(whys.some((w) => w.evidence === "statistical"));
		for (const w of whys) assert.equal(w.evidence === "statistical", w.how.startsWith("Your pages on"), w.how);
	});

	it("'Earlier in this course' lists only ideas an earlier step of the same series teaches", async () => {
		// It replaced "Before you read", whose guessed prerequisites were right 3 times in 11 against the gold set.
		const { earlierInCourse } = await import("../src/server/library.ts");
		const { courseStep } = await import("../src/core/concept-extract.ts");
		assert.deepEqual(courseStep("RT1101 F3 - Stabilitet och poler"), { series: "f", n: 3 });
		assert.deepEqual(courseStep("MS1402 Lecture notes 2 - Expectation"), { series: "lecture", n: 2 });
		assert.deepEqual(courseStep("RT1101 Övning 1 - Stabilitet och stegsvar"), { series: "övning", n: 1 });
		for (const t of ["RT1101 Kurs-PM", "ML2301 Course PM", "RT1101 Formelsamling", "My ML notes"]) assert.equal(courseStep(t), null, t);
		const docs = library.listDocs();
		const lc = library.libraryConcepts();
		const termsOf = (id: string) => new Set(lc.concepts.filter((c) => c.docs.some((d) => d.doc === id)).map((c) => c.name));
		const byTitle = (s: string) => docs.find((d) => d.title.startsWith(s))!;
		// Lecture 5 goes on with what Lecture 2 taught, though it treats it too (the review found it missing).
		assert.ok(earlierInCourse(byTitle("ML2301 Lecture 5").id).some((e) => e.name === "gradient descent" && /Lecture 2/.test(e.docTitle)));
		const f4 = earlierInCourse(byTitle("RT1101 F4").id);
		assert.ok(f4.some((e) => e.name === "dämpning" && e.docTitle.startsWith("RT1101 F3")), JSON.stringify(f4));
		for (const t of ["RT1101 Kurs-PM", "RT1101 Övning 1", "ML2301 Course PM", "RT1101 F1"]) assert.deepEqual(earlierInCourse(byTitle(t).id), [], t);
		let listed = 0;
		for (const d of docs) {
			const step = courseStep(d.title);
			for (const e of earlierInCourse(d.id)) {
				listed++;
				const from = docs.find((x) => x.id === e.doc)!;
				const fs_ = courseStep(from.title)!;
				assert.ok(from.folder === d.folder && step && fs_.series === step.series && fs_.n < step.n, `${d.title}: ${e.name} from ${from.title}`);
				assert.ok(termsOf(from.id).has(e.name), `${d.title}: ${e.name}`);
			}
		}
		assert.ok(listed >= 8, `listed ${listed}`);
	});

	it("Listen mode's answer key is the documents' own defining sentences, each in its document's language", async () => {
		const { reviewQueue } = await import("../src/server/library.ts");
		// The learner has shown they hold the ideas the documents define; those are what Listen reads.
		await holdByEvidence(library.libraryConcepts().concepts.filter((c) => c.occurrences.some((o) => o.defines)).map((c) => c.name));
		const { due } = reviewQueue();
		const all = [...due, ...reviewQueue(slugs.Reglerteknik).due];
		assert.ok(all.length > 0 && all.every((i) => i.spoken.length > 0), "every card has something to listen to");
		const sv = all.find((i) => i.spoken.some((p) => p.lang === "sv") && i.promptSpoken.some((p) => p.text === i.name && p.lang === "sv"));
		assert.ok(sv, "a Reglerteknik card is read in Swedish");
		// The question: English around, each quoted name in its own language.
		const q = sv.promptSpoken;
		const flat = (t: string) => t.replace(/"/g, "").replace(/\s+([?.,])/g, "$1").replace(/\s+/g, " ").trim();
		assert.equal(flat(q.map((p) => p.text).join(" ")), flat(sv.prompt));
		assert.ok(q.some((p) => p.text === sv.name && p.lang === "sv") && q.some((p) => p.lang === "en" && /Explain/.test(p.text)), JSON.stringify(q));
		// An English name is English even where only the Swedish notes use it ("feedback" beside "återkoppling").
		const voiced = new Map(all.flatMap((i) => i.promptSpoken.map((p) => [p.text, p.lang] as const)));
		for (const [name, lang] of [["feedback", "en"], ["transfer function", "en"], ["återkoppling", "sv"], ["kretsförstärkning", "sv"]] as const) if (voiced.has(name)) assert.equal(voiced.get(name), lang, name);
		// The other name is asked for, not presented as a riddle ("X and Y are the same idea. Where does each come from?").
		const twin = all.find((i) => i.name === "återkoppling");
		if (twin) assert.match(twin.prompt, /give its English name/);
		// No question on a statistical link ("How does maximum likelihood lead to gaussian noise?").
		for (const i of all) if (i.partner) assert.ok(i.partner.role === "same-as" || !/^Your pages on/.test(i.partner.how), `${i.name}: ${i.prompt}`);
		// No part is punctuation alone (the voice refused "?").
		for (const i of all) for (const p of i.promptSpoken) assert.doesNotMatch(p.text, /^[?.!,;:]+$/, i.prompt);
		// A Swedish part is Swedish text, an English part English: no Swedish read with the English voice.
		for (const i of all) for (const p of i.spoken) if (p.lang) assert.equal(/[åäö]/i.test(p.text) && !/\b(the|is|of)\b/.test(p.text) ? "sv" : p.lang, p.lang, `${i.name}: ${p.text}`);
		// The snippet where an idea is defined is the defining sentence, whole: not the section's first mention
		// ("Varför minskar återkoppling störningar?" was read as the answer), and not cut at a PDF line break.
		const defining = library.libraryConcepts().concepts.flatMap((c) => c.occurrences.filter((o) => o.defines).map((o) => [c.name, o.snippet] as const));
		assert.ok(defining.length >= 20);
		for (const [name, snip] of defining) assert.doesNotMatch(snip, /\?\s*$/, `${name}: ${snip}`);
		assert.match(defining.find(([n]) => n === "artificial neuron")?.[1] ?? "", /weighted sum of its inputs, adds a bias/);
		// The answer read is the sentence that defines it, chosen by its wording, and never the app's own
		// account of its statistics ("Your pages on X keep using Y").
		const back = all.find((i) => i.name === "återkoppling");
		if (back) assert.match(back.spoken[0]!.text, /kallas återkoppling/, JSON.stringify(back.spoken));
		for (const i of all) for (const p of i.spoken) assert.doesNotMatch(p.text, /^Your pages on|it is in the name|sections share them/, `${i.name}: ${p.text}`);
		// "Review this document": only that document's own terms, its strongest first.
		const f4 = library.listDocs().find((d) => d.title.startsWith("RT1101 F4"))!;
		const f4Terms = library.libraryConcepts().concepts.filter((c) => c.docs.some((d) => d.doc === f4.id));
		await holdByEvidence(f4Terms.map((c) => c.name));
		const scoped = reviewQueue(undefined, new Date(), f4.id);
		assert.equal(scoped.doc?.title, f4.title);
		assert.ok(scoped.due.length > 0 && scoped.due.every((i) => f4Terms.some((c) => c.name === i.name)), scoped.due.map((i) => i.name).join(", "));
		const best = [...f4Terms].sort((a, b) => b.docs.find((d) => d.doc === f4.id)!.score - a.docs.find((d) => d.doc === f4.id)!.score)[0]!;
		assert.ok(scoped.due.some((i) => i.name === best.name), "the document's strongest term is held, so it is among them");
		// A document nothing is held from is studying, not review: no items, and the page offers to teach it.
		assert.ok(scoped.doc?.folder && scoped.doc.textPath);
		// The course's two-language glossary: the pairs the Swedish notes give, each with its definition.
		const { courseGlossary } = await import("../src/server/library.ts");
		const glossary = courseGlossary(slugs.Reglerteknik!);
		assert.ok(glossary.length >= 15, `${glossary.length} pairs`);
		const fb = glossary.find((e) => e.sv === "återkoppling");
		assert.equal(fb?.en, "feedback");
		assert.match(fb?.definition?.text ?? "", /kallas återkoppling/);
		assert.equal(fb?.definition?.lang, "sv");
		for (const e of glossary) assert.ok(!/^(the|a|an)\b/.test(e.sv) && e.sv !== e.en, `${e.sv} / ${e.en}`);
		const { answerSentences } = await import("../src/server/library.ts");
		const pick = (xs: [string, boolean][]) => answerSentences(xs.map(([snippet, defines]) => ({ snippet, defines }))).map((x) => x.snippet);
		assert.deepEqual(pick([["Egenvärdena är 3 och -2.", true], ["Maximum likelihood estimation", false], ["Varför minskar återkoppling störningar?", true], ["Att föra tillbaka mätningen av y till ingången kallas återkoppling (feedback).", false]]), ["Att föra tillbaka mätningen av y till ingången kallas återkoppling (feedback)."]);
		assert.deepEqual(pick([["Expectation, variance, standard deviation, covariance and correlation.", false], ["The correlation is the standardised covariance of the two variables.", true]]), ["The correlation is the standardised covariance of the two variables."]);
	});

	it("points a learning path's 'Read' at the document about the idea, not the course PM that lists it", async () => {
		const { learningPath } = await import("../src/server/library.ts");
		const readOf = (name: string) => learningPath(name)?.steps.find((s) => s.name === name)?.read?.docTitle;
		// Measured before: logistic regression -> "ML2301 Course PM", variance -> "ML2301 Exercise sheet 1".
		assert.equal(readOf("logistic regression"), "ML2301 Lecture 3 - Classification and logistic regression");
		assert.equal(readOf("variance"), "MS1402 Lecture notes 2 - Expectation, variance and common distributions");
		assert.equal(readOf("gradient descent"), "ML2301 Lecture 2 - Gradient descent and regularization");
		assert.equal(readOf("överföringsfunktion"), "RT1101 F2 - Laplacetransform och överföringsfunktioner");
	});

	it("keeps course-PM admin words, genitive fragments and everyday phrases out of the concepts", () => {
		const names = new Set(library.libraryConcepts().concepts.map((c) => c.name));
		for (const noise of ["introduktion", "ordinary", "kursansvarig", "övningsledare", "laborationsassistent", "mottagningstid", "tentamensperioden", "tentamensschemat", "anmälan", "kursboken", "större problem", "systemets poler", "slutna systemets", "office hours", "course coordinator", "hand in", "required part"]) {
			assert.ok(!names.has(noise), `noise "${noise}"`);
		}
		for (const n of names) assert.doesNotMatch(n, /^\S{5,}(?:ets|ens|ans) \S+$/u, `genitive phrase "${n}"`);
	});

	it("names ideas, not symbols, admin or fragments: a hand-labelled gold set (junk <= 8 of 23, no real concept lost)", () => {
		// tests/fixtures/semester-gold/concepts.json, labelled 5 Nov before any of the filters was written.
		// Measured: 23 junk and 0 real lost before (precision 85.9%), 9 junk and 0 real lost after (94.1%).
		const gold = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "semester-gold", "concepts.json"), "utf8")) as { junk: string[]; real: string[]; ambiguous: string[] };
		const names = new Set(library.libraryConcepts().concepts.map((c) => c.name));
		const junk = gold.junk.filter((n) => names.has(n));
		const lost = gold.real.filter((n) => !names.has(n));
		assert.ok(junk.length <= 8, `junk kept: ${junk.join(", ")}`);
		// "sum" is an operator word ("sum x = 3", "sum_i"): measured from how the library uses it, not listed.
		assert.ok(!names.has("sum"), "sum");
		for (const n of ["sigmoid", "gradient descent", "learning rate", "variance", "matrix", "likelihood"]) assert.ok(names.has(n), `${n} survives`);
		assert.deepEqual(lost, [], "real concepts lost");
		// Each class has its rule; these stay out.
		for (const n of ["dz", "sigma hat", "beta", "two events", "two sided", "examiner", "graded pass", "slow direction", "curve", "observed data", "polen ligger", "deviation", "bayes'", "central limit"]) assert.ok(!names.has(n), n);
		// "X is called Y" names Y: "Two events are called disjoint".
		assert.ok(names.has("disjoint"));
	});

	it("search finds a Swedish term in the English courses through its English name", () => {
		const r = searchLibrary("återkoppling");
		assert.ok(r.twins.includes("feedback"), JSON.stringify(r.twins));
		const inFolders = new Set(r.hits.map((h) => h.folder));
		assert.ok(inFolders.has(slugs.Reglerteknik!));
		assert.ok(inFolders.has(slugs["Machine Learning"]!), "the ML lecture on feedback, found through the twin");
		assert.ok(r.hits.some((h) => h.via === "feedback"));
		// The start of a word finds the word (measured before: "backprop" found nothing).
		const bp = searchLibrary("backprop");
		assert.ok(bp.hits.length > 0 && bp.hits[0]!.words.includes("backpropagation"), JSON.stringify(bp.hits[0]?.words));
		assert.equal(searchLibrary("zzzqqq").hits.length, 0);
		// A question, not a phrase (the student review: "how does the sigmoid squash" found nothing, because
		// no section has both words): the sections with one of them. A word no document uses is said and left out.
		const sq = searchLibrary("how does the sigmoid squash");
		assert.ok(sq.hits.length > 0, "the lecture says the sigmoid squashes, a section before it names it");
		assert.ok(sq.hits[0]!.words.includes("squash") || sq.hits[0]!.words.includes("sigmoid"), JSON.stringify(sq.hits[0]));
		const wob = searchLibrary("how does the sigmoid wobble");
		assert.deepEqual(wob.unknown, ["wobble"]);
		assert.ok(wob.hits.length > 0 && wob.hits.every((h) => h.words.includes("sigmoid") && !h.missing), JSON.stringify(wob.hits[0]));
		// No section has both words: the ones with one of them, each saying what it lacks.
		const part = searchLibrary("sigmoid överföringsfunktion");
		assert.ok(part.hits.length > 0 && part.hits.every((h) => h.missing?.length === 1), JSON.stringify(part.hits.slice(0, 2)));
		// All the words in one place: no "missing" at all.
		assert.ok(searchLibrary("gradient descent").hits.every((h) => !h.missing));
		// A decimal does not end a sentence: "y_hat = 1.5 + 0.8x", not "y_hat = 1.".
		const dec = searchLibrary("fitted line");
		assert.ok(dec.hits.some((h) => /1\.5 \+ 0\.8x/.test(h.snippet)), dec.hits.map((h) => h.snippet).join(" | "));
		// Snippets are plain text: no "## Vad menas med stabilitet?" or "**marginell stabilitet**".
		for (const h of searchLibrary("stabilitet").hits) assert.doesNotMatch(h.snippet, /^#|\*\*/, h.snippet);
	});

	it("StudyFlow's day lands in the right folders: three blocks, four tasks, three exams", async () => {
		// (Dictation first: what local Whisper is told to expect on each course's pages.)
		const { dictationVocabulary } = await import("../src/server/dictation-vocabulary.ts");
		const rt = dictationVocabulary({ folder: slugs.Reglerteknik });
		assert.equal(rt.en, undefined, "Reglerteknik is all Swedish");
		for (const term of ["återkoppling", "överföringsfunktion", "stabilitet"]) assert.ok(rt.sv?.includes(term), `${term} in ${rt.sv}`);
		const ml = dictationVocabulary({ doc: library.listDocs().find((d) => d.folder === slugs["Machine Learning"])!.id });
		assert.ok(ml.en?.includes("gradient descent") && !ml.en.includes("återkoppling"), `${ml.en}`);
		assert.ok(ml.en!.length <= 40 && ml.en!.join(", ").length <= 600);
		const whole = dictationVocabulary();
		assert.ok(whole.sv?.length && whole.en?.length, "no folder: the whole library, both languages");

		assert.deepEqual(sf.saveStudyflowSettings({ execUrl: mock.url }), { execUrl: mock.url });
		for (const [course, code] of Object.entries(COURSE_OF)) assert.equal(updateFolderMeta(slugs[course]!, { studyflowCourse: code }), true);
		const t = await sf.studyflowToday(true);
		assert.equal(t.ok, true, t.error);
		assert.deepEqual([...t.courses].sort(), ["ML2301", "MS1402", "RT1101"]);
		assert.deepEqual(t.blocks.map((b) => [b.id, b.folder]), [["blk_rt_am", slugs.Reglerteknik], ["blk_ml_pm", slugs["Machine Learning"]], ["blk_ms_late", slugs["Probability and Statistics"]]]);
		assert.equal(t.blocks[0]!.title, "Övning 1: stabilitet och stegsvar", "the leading emoji is stripped, the å kept");
		// Study opens the document the work is about, not just the course.
		assert.equal(t.blocks[0]!.doc?.title, "RT1101 Övning 1 - Stabilitet och stegsvar");
		assert.equal(t.blocks[1]!.doc, undefined, "Assignment 1 has no document of its own: no guess");
		assert.equal(t.blocks[2]!.doc?.title, "MS1402 Exercise set 2");
		assert.equal(t.work.find((w) => w.taskId === "task_ms_read3")?.doc?.title, "MS1402 Lecture notes 3 - Estimation");
		assert.equal(t.blocks.some((b) => b.done), false);
		assert.equal(t.work.length, 4);
		assert.equal(t.work.find((w) => w.taskId === "task_rt_ov1")?.remainingHours, 5);
		assert.deepEqual(t.exams.map((e) => e.course), ["MS1402", "RT1101", "ML2301"]);
		for (const e of t.exams) assert.equal(getFolder(e.folder!)?.examSource, "studyflow", e.course);
		// Review puts the held concepts of the course with an exam in 12 days first.
		const { reviewQueue } = await import("../src/server/library.ts");
		await holdByEvidence(library.libraryConcepts().concepts.map((c) => c.name));
		const q = reviewQueue();
		assert.equal(q.exams[0]?.title, "Probability and Statistics");
		assert.ok(q.due.length >= 6);
		for (const item of q.due.slice(0, 6)) assert.ok(item.folders.includes("Probability and Statistics"), `${item.name}: ${item.folders}`);
	});

	it("studying syncs back: minutes lower the remaining hours, a done step completes the task", async () => {
		const rt = slugs.Reglerteknik!;
		const a = await sf.finishStudySession({ minutes: 90, label: "Övning 1, first half", folder: rt, studyflow: { taskId: "task_rt_ov1", blockId: "blk_rt_am", course: "RT1101" } });
		assert.equal(a.queued, 0);
		let t = await sf.studyflowToday(true);
		assert.equal(t.work.find((w) => w.taskId === "task_rt_ov1")?.remainingHours, 3.5);

		const b = await sf.finishStudySession({ minutes: 60, label: "Övning 1, done", folder: rt, studyflow: { taskId: "task_rt_ov1", course: "RT1101", stepDone: { courseId: "RT1101", nodeId: "ovning_1" } } });
		assert.deepEqual(b.sent.map((s) => [s.action, s.ok]), [["log_focus_session", true], ["passport_record_step", true]]);
		t = await sf.studyflowToday(true);
		assert.equal(t.work.some((w) => w.taskId === "task_rt_ov1"), false, "completed work leaves the list");
		assert.equal(t.work.length, 3);
		assert.equal(t.blocks.find((x) => x.id === "blk_rt_am")?.status, "done");
		assert.equal(t.blocks.find((x) => x.id === "blk_rt_am")?.done, true, "Today shows the block as done");
		assert.equal(t.blocks.find((x) => x.id === "blk_ml_pm")?.done, undefined);
		assert.equal(mock.state.minutes.get("task_rt_ov1"), 150);
		// The other courses are untouched.
		assert.equal(t.work.find((w) => w.taskId === "task_ml_a1")?.remainingHours, SEMESTER.tasks.find((x: { id: string }) => x.id === "task_ml_a1")!.hours);
		assert.equal(sf.studySessions().filter((s) => s.folder === rt).length, 2);
	});

	it("remembers where you stopped reading each document, and forgets it with the document", async () => {
		const { recordReading, readingPlaces } = await import("../src/server/library.ts");
		const f3 = library.listDocs().find((d) => d.title.includes("F3"))!;
		const secs = library.docSections(f3.id);
		const place = recordReading(f3.id, secs[2]!.id);
		assert.deepEqual({ section: place?.section, index: place?.index, of: place?.of }, { section: secs[2]!.id, index: 2, of: secs.length });
		assert.equal(recordReading(f3.id, "no-such-section"), null);
		assert.equal(recordReading("nosuchdoc1", secs[0]!.id), null);
		assert.equal(readingPlaces()[f3.id]?.section, secs[2]!.id);
		const note = library.saveNote({ folder: slugs.Reglerteknik!, title: "Mina anteckningar", text: ["# Poler", "", "Polerna avgör stabiliteten."].join("\n") });
		recordReading(note.id, library.docSections(note.id)[0]!.id);
		assert.ok(readingPlaces()[note.id]);
		library.deleteDoc(note.id);
		assert.equal(readingPlaces()[note.id], undefined);
		assert.equal(library.libraryRevision() > 0, true);
	});
});

describe("matchWorkDoc: which document a piece of StudyFlow work is about", async () => {
	const { matchWorkDoc } = await import("../src/core/work-doc.ts");
	const docs = [
		"RT1101 F1 - Introduktion och återkoppling", "RT1101 F3 - Stabilitet och poler", "RT1101 Övning 1 - Stabilitet och stegsvar",
		"RT1101 Lösningar övning 1 - Stabilitet och stegsvar", "ML2301 Lecture 1 - Supervised learning and linear regression",
		"ML2301 Lecture 3 - Classification and logistic regression", "ML2301 Exercise sheet 1", "MS1402 Lecture notes 3 - Estimation",
		"MS1402 Exercise set 2", "Old exam 2024", "Old exam 2024 (copy)",
	].map((title, i) => ({ id: `d${i}`, title }));
	const m = (work: string) => matchWorkDoc(work, docs)?.title;
	it("a numbered item by its number and the word before it", () => {
		assert.equal(m("Övning 1: stabilitet och stegsvar"), "RT1101 Övning 1 - Stabilitet och stegsvar", "the sheet, not its solutions");
		assert.equal(m("Exercise set 2"), "MS1402 Exercise set 2");
		assert.equal(m("Read lecture notes 3: estimation"), "MS1402 Lecture notes 3 - Estimation");
		assert.equal(m("Läs F3 till tisdag"), "RT1101 F3 - Stabilitet och poler");
	});
	it("no guess when the number or the word differs", () => {
		assert.equal(m("Assignment 1: linear and logistic regression"), undefined, "not Lecture 1, not Exercise sheet 1");
		assert.equal(m("Övning 2"), undefined);
		assert.equal(m("Exercise set 3"), undefined);
		assert.equal(m("RT1101"), undefined, "a course code alone names nothing");
	});
	it("without a number: every content word, at least two", () => {
		assert.equal(m("Classification and logistic regression"), "ML2301 Lecture 3 - Classification and logistic regression");
		assert.equal(m("Regression"), undefined, "one word is too little");
		assert.equal(m("Logistic regression and neural networks"), undefined, "a word the title lacks");
	});
	it("an exact tie is no match", () => {
		assert.equal(matchWorkDoc("Old exam 2024", [{ id: "a", title: "Old exam 2024" }, { id: "b", title: "Old exam 2024" }]), undefined);
	});
});

describe("answerCoverage: the free check of a recall answer", async () => {
	const { answerCoverage } = await import("../src/core/answer-check.ts");
	const ideas = [{ name: "feedback", aliases: ["återkoppling"] }, { name: "setpoint", aliases: ["börvärde"] }, { name: "eigenvalue", aliases: [] }];
	it("names an idea by its inflections, in either language", () => {
		assert.deepEqual(answerCoverage("You compare the output with the setpoints and use the eigenvalues.", ideas), { named: ["setpoint", "eigenvalue"], missing: ["feedback"] });
		assert.deepEqual(answerCoverage("Med återkopplingen jämförs utsignalen med börvärdet.", ideas).named, ["feedback", "setpoint"]);
	});
	it("an empty answer or no ideas checks nothing", () => {
		assert.deepEqual(answerCoverage("  ", ideas), { named: [], missing: [] });
		assert.deepEqual(answerCoverage("feedback", []), { named: [], missing: [] });
	});
});
