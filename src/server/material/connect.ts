/**
 * Material lifecycle step 5 (docs/design/material-lifecycle.md): what a course's material says about the LEARNER, written into
 * the one learner model through its write door (server/learner-model.ts recordShownOutside, recordIdeaLinks):
 *   - their own work (role own_work or feedback) exercises units: shown outside the app, weighted by its grade;
 *   - a part StudyFlow says they passed exercises the units its briefs teach;
 *   - a course StudyFlow says they passed in full, or whose exam it says they passed: every unit of it is familiar. The learner model
 *     reads that from StudyFlow itself (server/learner-model.ts topicPass), for every passed course; here it is only said on the
 *     receipt, and the parts are not judged one by one (no model call for them);
 *   - a unit that IS an idea the app holds from elsewhere (another course, the knowledge graph, a concept) is linked to it.
 * The model judges every relation (one call, prompts/setup/material-connect.md); code checks the ids and stores the links.
 * Nothing is mapped by name between courses here.
 */
import { Type, type Static } from "typebox";
import { OWN_ROLES } from "../../core/doc-role.ts";
import type { LibraryDoc } from "../../core/contracts.ts";
import { setupPrompt } from "../../agent/setup-prompts.ts";
import { runSubmitAgent } from "../../agent/subagents/submit-agent.ts";
import type { PiEngine } from "../../agent/models.ts";
import { courseUnits } from "../../store/know-check.ts";
import { docSections, studyDocs } from "../../store/library.ts";
import { recordIdeaLinks, recordShownOutside, type ShownOutside } from "../learner-model.ts";
import { learnerModel } from "../learner-model.ts";
import { engineForRole } from "../chat-handler.ts";
import { topicsPassed } from "../../core/passport-facts.ts";

const schema = Type.Object({
	work: Type.Array(Type.Object({ doc: Type.String(), units: Type.Array(Type.String()) })),
	parts: Type.Array(Type.Object({ part: Type.String(), units: Type.Array(Type.String()) })),
	links: Type.Array(Type.Object({ unit: Type.String(), idea: Type.String(), relation: Type.Union([Type.Literal("same"), Type.Literal("part")]) })),
});
type Answer = Static<typeof schema>;

/** What StudyFlow says the learner passed in this course (read by the caller from the cached StudyFlow facts). */
export interface PassedFacts { passed: string[]; unpassed: string[]; partsTotal: number; /** The passed parts of exam kind, when known. */ passedExams?: string[] }

export interface Connected {
	/** Units that now count as familiar, each with why, in plain words. */
	familiar: { unit: string; name: string; why: string }[];
	/** Units of this course linked to an idea the app held from elsewhere. */
	linked: { unit: string; name: string; idea: string }[];
	/** Own work that was read, and how many rows were new in the learner model. */
	ownWork: number;
	written: number;
	/** The whole course is passed: every unit counts as familiar. */
	coursePassed: boolean;
}

const EXCERPT = 1500;
const BRIEF = 500;
const MAX_IDEAS = 80;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const textOf = (id: string, n: number) => docSections(id).map((s) => `${s.title}\n${s.text}`).join("\n").slice(0, n);
/** The course has parts and none is left: passed. */
export const coursePassed = (f: PassedFacts | undefined): boolean => Boolean(f && f.partsTotal > 0 && f.unpassed.length === 0);

/**
 * Connects one course's material to the learner. `docs`: the documents to judge (an arrival's); absent, every own work of the
 * course. Runs no model when there is nothing to judge. Writes only through the trust ladder's door.
 */
export async function connectMaterial(folder: string, opts: { docs?: readonly string[]; passed?: PassedFacts; engine?: PiEngine | undefined; signal?: AbortSignal } = {}): Promise<Connected> {
	const cu = courseUnits(folder);
	const units = cu.units;
	const nameOf = (id: string) => cu.info.get(id)?.name ?? units.find((u) => u.id === id)?.name ?? id;
	const unitFolder = cu.folder; // "@concept" when the course has no skill map: its units are concepts
	const out: Connected = { familiar: [], linked: [], ownWork: 0, written: 0, coursePassed: coursePassed(opts.passed) };
	if (!units.length) return out;
	const rows: ShownOutside[] = [];
	const say = (unit: string, why: string) => { if (!out.familiar.some((f) => f.unit === unit)) out.familiar.push({ unit, name: nameOf(unit), why }); };

	// Every topic passed (the course, or its exam): the model holds each unit as familiar from StudyFlow itself; the receipt says so.
	const allPassed = topicsPassed(opts.passed);
	if (allPassed) for (const u of units) say(u.id, allPassed.how === "course" ? "you passed the course in StudyFlow" : `you passed ${clip(allPassed.what, 60)} in StudyFlow`);

	const all = studyDocs(folder);
	const wanted = opts.docs ? new Set(opts.docs) : null;
	const own = all.filter((d) => d.role && OWN_ROLES.includes(d.role) && (!wanted || wanted.has(d.id)));
	const parts = allPassed ? [] : (opts.passed?.passed ?? []);
	const briefs = parts.length ? all.filter((d) => d.role === "assignment_instructions" || d.role === "exercise") : [];
	// Ideas held elsewhere, read through the one learner model: other courses, the graph, concepts from lessons (solid or familiar; a claim never).
	let ideas: { level: number; keys?: string[]; text: string; course?: string; from: string }[] = [];
	try { ideas = learnerModel().ladder(folder).items.filter((i) => i.level !== 3 && i.keys?.length); } catch { /* nothing held: no links */ }
	const seenIdea = new Set<string>();
	const ideaList = ideas.filter((i) => { const k = i.keys![0]!; if (seenIdea.has(k)) return false; seenIdea.add(k); return true; }).slice(0, MAX_IDEAS).map((i, n) => ({ id: `I${n + 1}`, name: i.keys![0]!, text: i.text, from: i.course ? `${i.course}` : i.from }));
	out.ownWork = own.length;

	const engine = "engine" in opts ? opts.engine : engineForRole("extractor");
	if ((own.length || parts.length || ideaList.length) && engine) {
		const unitIds = new Set(units.map((u) => u.id));
		const docById = new Map<string, LibraryDoc>(own.map((d) => [d.id, d]));
		const prompt = [
			"## This course's units (id: name — description)",
			...units.map((u) => `- ${u.id}: ${u.name}${cu.info.get(u.id)?.description ? ` — ${clip(cu.info.get(u.id)!.description, 160)}` : ""}`),
			...(own.length ? ["", "## Their own work in this course", ...own.map((d) => `--- doc ${d.id} | ${d.title} | ${d.role === "feedback" ? "feedback on their work" : "their own work"}${d.graded ? ` | graded: ${d.graded.outcome}${d.graded.quote ? ` ("${d.graded.quote}")` : ""}` : " | no grade given"}\n${textOf(d.id, EXCERPT)}`)] : []),
			...(parts.length ? ["", "## Parts they passed in StudyFlow", ...parts.map((p) => `- ${p}`), ...(briefs.length ? ["", "## The course's assignment and exercise briefs", ...briefs.map((d) => `--- ${d.title}\n${textOf(d.id, BRIEF)}`)] : [])] : []),
			...(ideaList.length ? ["", "## Ideas the app holds about them from elsewhere (id | idea | where)", ...ideaList.map((i) => `- ${i.id} | ${clip(i.text, 140)} | ${clip(i.from, 80)}`)] : []),
		].join("\n");
		const answer = await runSubmitAgent<Answer>({
			role: "extractor", toolName: "submit_connections", toolDescription: "Submit the connections, once.", parameters: schema,
			fill: (input) => ({ work: input.work ?? [], parts: input.parts ?? [], links: input.links ?? [] }),
			systemPrompt: setupPrompt("material-connect.md"), prompt, engine, signal: opts.signal, onStep: () => {},
			neverSubmitted: "The model did not submit the connections.", maxTurns: 3,
		});
		// Code checks every id; what does not fit is dropped, never guessed.
		for (const w of answer.work) {
			const d = docById.get(w.doc);
			if (!d) continue;
			for (const u of w.units.filter((x) => unitIds.has(x))) {
				const outcome = d.graded?.outcome ?? "unknown";
				rows.push({ folder: unitFolder, unit: u, kind: "graded-work", ref: d.id, outcome });
				if (outcome !== "failed") say(u, `your own work "${clip(d.title, 50)}"${outcome === "passed" ? " was passed" : outcome === "partly" ? " was passed with remarks" : ""}`);
			}
		}
		for (const p of answer.parts) {
			const part = parts.find((x) => x.trim().toLowerCase() === p.part.trim().toLowerCase());
			if (!part) continue;
			for (const u of p.units.filter((x) => unitIds.has(x))) { rows.push({ folder: unitFolder, unit: u, kind: "passed-part", ref: part, outcome: "passed" }); say(u, `you passed "${clip(part, 60)}" in StudyFlow`); }
		}
		const links: { unitName: string; idea: string; relation: "same" | "part"; how: string }[] = [];
		for (const l of answer.links) {
			const idea = ideaList.find((i) => i.id.toLowerCase() === l.idea.trim().toLowerCase());
			if (!idea || !unitIds.has(l.unit)) continue;
			links.push({ unitName: nameOf(l.unit), idea: idea.name, relation: l.relation, how: `${l.relation === "same" ? "the same idea as" : "part of"} ${idea.name} (${clip(idea.from, 60)})` });
			out.linked.push({ unit: l.unit, name: nameOf(l.unit), idea: idea.name });
		}
		recordIdeaLinks(links);
	}
	out.written = recordShownOutside(rows);
	return out;
}
