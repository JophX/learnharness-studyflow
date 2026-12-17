/**
 * C03: a model reads only the documents whose role no heuristic settled (src/core/doc-role.ts), a short excerpt of
 * each, and names the role. Its answer is marked "model" so the folder page can show it as a guess; the learner's own
 * choice and every heuristic role stay as they are.
 */
import { Type, type Static } from "typebox";
import { DOC_ROLES, guessRole, OWN_ROLES, ROLE_SET, roleContradiction, shapeOf, unfoundQuote, type DocRole } from "../core/doc-role.ts";
import type { LibraryDoc } from "../core/contracts.ts";
import { setupPrompt } from "../agent/setup-prompts.ts";
import { runSubmitAgent } from "../agent/subagents/submit-agent.ts";
import type { PiEngine } from "../agent/models.ts";
import { docSections, getDoc, studyDocs, updateDoc } from "../store/library.ts";
import { engineForRole } from "./chat-handler.ts";

const outcome = Type.Union([Type.Literal("passed"), Type.Literal("partly"), Type.Literal("failed"), Type.Literal("unknown")]);
const schema = Type.Object({
	roles: Type.Array(Type.Object({
		id: Type.String({ description: "The document id exactly as given." }),
		role: Type.Union(DOC_ROLES.map((r) => Type.Literal(r))),
		reason: Type.Optional(Type.String({ description: "One short sentence quoting a few words of the document that show the role." })),
		grade: Type.Optional(Type.Object({
			outcome,
			quote: Type.Optional(Type.String({ description: "The words in the document that give the grade or verdict, copied exactly." })),
		}, { description: "Only for own_work and feedback: how the work was graded, when the document says so." })),
	})),
});
type Answer = Static<typeof schema>;

const EXCERPT = 1200;
/** Code says what it is in its first lines (a header comment, a function line); a short look is enough. */
const CODE_EXCERPT = 400;
/** One model call reads at most this much: a folder of 300 files is sorted in several calls, not one that does not fit. */
const BATCH_CHARS = 30_000;
const BATCH_DOCS = 40;

/** Documents the model has not looked at under the current role list: no role a heuristic settled, not the learner's, not set aside. */
export function needsSort(d: LibraryDoc): boolean {
	return d.kind !== "note" && !d.setAside && d.roleBy !== "you" && (d.roleBy === "model" || !d.role || Boolean(d.roleUnsure)) && (d.roleAsked ?? 0) < ROLE_SET;
}

/** Documents of a folder with no role (unsure, not yet guessed by a model): one model call for all of them. */
export interface RoleOutcome {
	asked: number;
	set: number;
	/** Documents still without a role after the look, with the plain reason. */
	left: { id: string; title: string; why: string }[];
	/** Roles the learner set that the name or text points away from: offered, never applied. */
	suggest: { id: string; title: string; from: DocRole; to: DocRole; why: string }[];
	/** Documents that already had a role and were not looked at again. */
	kept: number;
}

/** Roles the learner chose that the file name or text disagrees with. Offered as a one-click change, never applied. */
export function roleSuggestions(folderSlug: string): RoleOutcome["suggest"] {
	const out: RoleOutcome["suggest"] = [];
	for (const d of studyDocs(folderSlug)) {
		if (d.roleBy !== "you" || !d.role || d.kind === "note") continue;
		const g = guessRole({ title: d.title, fileName: d.fileName, kind: d.kind, sections: docSections(d.id) });
		if (g.role && g.role !== d.role) out.push({ id: d.id, title: d.title, from: d.role, to: g.role, why: g.reason });
	}
	return out;
}

export async function classifyUnsureRoles(folderSlug: string, engine: PiEngine | undefined = engineForRole("extractor"), opts: { onProgress?: (done: number, of: number) => void; signal?: AbortSignal } = {}): Promise<RoleOutcome> {
	const all = studyDocs(folderSlug).filter((d) => d.kind !== "note");
	const todo = all.filter(needsSort);
	const base = { suggest: roleSuggestions(folderSlug), kept: all.length - todo.length };
	if (!todo.length) return { asked: 0, set: 0, left: [], ...base };
	if (!engine) throw new Error("No model is set up. Choose one in Settings → Agent → Models.");
	const seen = new Map<string, string>();
	// Shown with the place it sat in ("no1/work/report"), which often says whose a file is; files of one place stay together.
	const blocks = [...todo].sort((a, b) => a.title.localeCompare(b.title)).map((d) => {
		const sections = docSections(d.id);
		const shape = shapeOf(sections);
		const code = d.kind === "txt" && /\.(m|py|r|jl|c|h|cpp|hpp|java|js|ts|sql)$/i.test(d.fileName ?? "");
		const excerpt = sections.map((s) => `${s.title}\n${s.text}`).join("\n").slice(0, code ? CODE_EXCERPT : EXCERPT);
		seen.set(d.id, excerpt);
		const now = d.role ? ` | now: ${d.role} (${d.roleBy === "model" ? "an earlier guess" : "from its name"})` : "";
		return { d, text: `--- id ${d.id} | ${d.title} | file ${d.fileName ?? d.title} | ${d.kind} | ${shape.sections} ${d.kind === "pdf" ? "pages" : "sections"}, ${shape.words} words, ${Math.round(shape.density)} words each${now}\n${excerpt}` };
	});
	const batches: (typeof blocks)[] = [];
	for (const b of blocks) {
		const last = batches[batches.length - 1];
		if (last && last.length < BATCH_DOCS && last.reduce((n, x) => n + x.text.length, 0) + b.text.length <= BATCH_CHARS) last.push(b);
		else batches.push([b]);
	}
	const byId = new Map(todo.map((d) => [d.id, d]));
	let set = 0, done = 0;
	const why = new Map<string, string>();
	for (const batch of batches) {
		if (opts.signal?.aborted) break;
		const answer = await runSubmitAgent<Answer>({
			role: "extractor",
			toolName: "submit_roles",
			toolDescription: "Submit the role of each document.",
			parameters: schema,
			fill: (input) => input as Answer,
			systemPrompt: setupPrompt("doc-role.md"),
			prompt: [
				`Say what each document in this course folder is. Roles: ${DOC_ROLES.join(", ")}.`,
				"Leave a document out when you cannot tell. Give every role a reason that quotes the document. Submit once, with every id you can place.",
				...batch.map((b) => b.text),
			].join("\n\n"),
			engine,
			signal: opts.signal,
			onStep: () => {},
			neverSubmitted: "The model did not submit any roles.",
			maxTurns: 3,
		});
		// The second look: a role the document's own shape or the model's own quotes contradict is dropped, never saved.
		for (const r of answer.roles) {
			const d = byId.get(r.id);
			if (!d || !batch.some((b) => b.d.id === r.id)) continue;
			const doc = { title: d.title, fileName: d.fileName, kind: d.kind, sections: docSections(d.id) };
			const bad = roleContradiction(r.role, r.reason, doc, seen.get(d.id) ?? "");
			if (bad) { console.warn(`[doc-roles] ${d.title}: dropped ${r.role}: ${bad}`); why.set(r.id, `its answer did not fit the text (${bad})`); continue; }
			// A grade is kept only on their own work, and its words only when they are really in the text.
			const own = OWN_ROLES.includes(r.role);
			const quoteBad = own && r.grade?.quote ? unfoundQuote(`"${r.grade.quote}"`, doc, docSections(d.id).map((s) => `${s.title}\n${s.text}`).join("\n")) : null;
			const graded = own && r.grade ? { outcome: quoteBad ? "unknown" as const : r.grade.outcome, ...(r.grade.quote && !quoteBad ? { quote: r.grade.quote.slice(0, 200) } : {}) } : null;
			if (updateDoc(r.id, { role: r.role, roleBy: "model", ...(r.reason ? { roleReason: r.reason } : {}), roleAsked: ROLE_SET, graded })) set++;
		}
		// Looked at under this list: a document left out is not asked again until the list changes or the learner asks.
		for (const b of batch) if (!getDoc(b.d.id)?.roleAsked) updateDoc(b.d.id, { roleAsked: ROLE_SET });
		done += batch.length;
		opts.onProgress?.(done, todo.length);
	}
	const left = todo.filter((d) => !getDoc(d.id)?.role).map((d) => ({ id: d.id, title: d.title, why: why.get(d.id) ?? "I could not tell what it is from the start of its text" }));
	return { asked: todo.length, set, left, ...base };
}
