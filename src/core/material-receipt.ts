/**
 * The receipt of one arrival of material (docs/design/material-lifecycle.md step 6): what was read, by role; what was skipped
 * and why; what was already here; the ideas added to the course map; what now counts as familiar, and why; and the next step.
 * Plain words, no system terms. Pure: the server gathers the facts (server/material/receipt.ts).
 */
import type { LibraryDoc } from "./contracts.ts";
import type { DocRole } from "./doc-role.ts";

/** How many of a role, said as a person says it: "9 lecture notes", "1 old exam". */
const PLURAL: Record<DocRole, [string, string]> = {
	course_pm: ["course plan", "course plans"], lecture_notes: ["lecture notes file", "lecture notes files"], lecture_slides: ["slide deck", "slide decks"],
	exercise: ["exercise set", "exercise sets"], formula_sheet: ["formula sheet", "formula sheets"], old_exam: ["old exam", "old exams"],
	exam_solutions: ["exam solution", "exam solutions"], assignment_instructions: ["assignment brief", "assignment briefs"], reading: ["article", "articles"],
	web_page: ["web page", "web pages"], course_code: ["course code file", "course code files"], own_work: ["piece of your own work", "pieces of your own work"],
	feedback: ["piece of feedback on your work", "pieces of feedback on your work"], other: ["file not for studying", "files not for studying"],
};
const ORDER: DocRole[] = ["lecture_notes", "lecture_slides", "exercise", "old_exam", "exam_solutions", "own_work", "feedback", "assignment_instructions", "formula_sheet", "reading", "course_pm", "course_code", "web_page", "other"];
const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
const list = (xs: readonly string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const clip = (s: string, m: number) => (s.length > m ? s.slice(0, m - 1).trimEnd() + "…" : s);

export interface ReceiptFacts {
	id: string;
	at: string;
	door: string;
	stage: "waiting" | "sorting" | "understanding" | "connecting" | "done" | "failed";
	note?: string;
	error?: string;
	/** The arrival's documents as they are now. */
	docs: readonly Pick<LibraryDoc, "id" | "title" | "role" | "setAside">[];
	same: readonly string[];
	refused: readonly { name: string; why: string }[];
	result?: { familiar: readonly { name: string; why: string }[]; linked: readonly { name: string; idea: string }[]; ideasBefore: number; ideasAfter: number; coursePassed?: boolean };
	/** What the knowledge graph has taken from the course's material so far (course-level, shown on the newest receipt). */
	graph?: { added: number; left: number };
	/** Where the course is: passed in StudyFlow, has a plan, or neither. */
	course: { passed: boolean; plan: boolean; /** The setup has written the plan and waits for the learner's yes. */ confirm?: boolean };
}

export type ReceiptNext = { kind: "working"; text: string } | { kind: "failed"; text: string } | { kind: "create-plan" | "confirm-plan" | "refresh-plan" | "nothing"; text: string };

export interface Receipt {
	id: string;
	at: string;
	/** The lines, each one sentence. */
	lines: string[];
	/** What was set aside, each with why: listed, never deleted. */
	skipped: { id: string; title: string; why: string }[];
	next: ReceiptNext;
}

const DOOR: Record<string, string> = { upload: "you added", export: "came from your Downloads", find: "the search found", chat: "you dropped in the chat", paste: "you pasted", canvas: "came from Canvas", earlier: "you added earlier" };

export function materialReceipt(f: ReceiptFacts): Receipt {
	const lines: string[] = [];
	const kept = f.docs.filter((d) => !d.setAside);
	const skipped = f.docs.filter((d) => d.setAside).map((d) => ({ id: d.id, title: d.title, why: d.setAside! }));
	const counts = new Map<DocRole, number>();
	for (const d of kept) if (d.role) counts.set(d.role, (counts.get(d.role) ?? 0) + 1);
	const unsorted = kept.filter((d) => !d.role).length;
	const sorting = f.stage === "waiting" || f.stage === "sorting";
	const parts = ORDER.filter((r) => counts.get(r)).map((r) => n(counts.get(r)!, ...PLURAL[r]));
	if (kept.length) {
		const tail = unsorted ? (sorting ? `${unsorted} still being sorted` : `${unsorted} I could not tell what ${unsorted === 1 ? "it is" : "they are"}`) : "";
		lines.push(`Read ${n(kept.length, "file", "files")} that ${DOOR[f.door] ?? "came in"}${parts.length || tail ? `: ${list([...parts, ...(tail ? [tail] : [])])}` : ""}.`);
	}
	if (skipped.length) lines.push(`Skipped ${n(skipped.length, "file", "files")} that ${skipped.length === 1 ? "is" : "are"} not material (empty, placeholders, logs, copies); ${skipped.length === 1 ? "it is" : "they are"} kept and listed below, nothing was deleted.`);
	if (f.same.length) lines.push(`${n(f.same.length, "file was", "files were")} already here, so nothing was added twice.`);
	if (f.refused.length) lines.push(`${n(f.refused.length, "file", "files")} could not be read: ${clip(list(f.refused.slice(0, 3).map((r) => `${r.name} (${r.why})`)), 220)}${f.refused.length > 3 ? ", and more" : ""}.`);
	const r = f.result;
	if (r) {
		const added = r.ideasAfter - r.ideasBefore;
		if (added > 0) lines.push(`Added ${n(added, "idea", "ideas")} to the course map${r.ideasBefore ? ` (it now has ${r.ideasAfter})` : ""}.`);
		else if (r.ideasAfter) lines.push(`The course map already holds these ideas (${r.ideasAfter}).`);
		if (r.familiar.length) {
			const byWhy = new Map<string, string[]>();
			for (const x of r.familiar) byWhy.set(x.why, [...(byWhy.get(x.why) ?? []), x.name]);
			const why = [...byWhy].slice(0, 3).map(([w, names]) => `${w} (${clip(list(names.slice(0, 4)), 140)}${names.length > 4 ? `, and ${names.length - 4} more` : ""})`);
			lines.push(`${n(r.familiar.length, "idea now counts", "ideas now count")} as familiar, so the course check asks about ${r.familiar.length === 1 ? "it" : "them"} at most once: ${list(why)}${byWhy.size > 3 ? ", and more" : ""}.`);
		}
		if (r.linked.length) lines.push(`${n(r.linked.length, "idea is", "ideas are")} the same as something you already met elsewhere: ${clip(list(r.linked.slice(0, 3).map((l) => `${l.name} is ${l.idea}`)), 220)}${r.linked.length > 3 ? ", and more" : ""}.`);
	}
	if (f.graph && (f.graph.added > 0 || f.graph.left > 0)) lines.push(`Added ${n(f.graph.added, "idea", "ideas")} to your knowledge graph${f.graph.left > 0 ? ` (${f.graph.left} ${f.graph.left === 1 ? "file" : "files"} still to read)` : ""}.`);
	if (!lines.length) lines.push("Nothing new came in.");

	let next: ReceiptNext;
	if (f.stage === "failed") next = { kind: "failed", text: `It stopped: ${f.error ?? "something went wrong"}.` };
	else if (f.stage !== "done") {
		const step = f.stage === "waiting" ? "starting in a moment" : f.note ?? (f.stage === "sorting" ? "sorting the files" : f.stage === "understanding" ? "reading the course: its ideas and old exams" : "connecting it to what you know");
		next = { kind: "working", text: `Working on it in the background: ${step.charAt(0).toLowerCase()}${step.slice(1)}.` };
	} else if (f.course.passed || r?.coursePassed) next = { kind: "nothing", text: "Nothing more to do here: the course is passed, and what it teaches now counts as familiar for your other courses." };
	else if (f.course.confirm) next = { kind: "confirm-plan", text: "Your plan is ready: look at it and confirm it." };
	else if (f.course.plan) next = { kind: "refresh-plan", text: "Your plan was made before these files: refresh it to use them." };
	else next = { kind: "create-plan", text: "Next: Create the plan. A short conversation about what you already know comes first." };
	return { id: f.id, at: f.at, lines, skipped, next };
}

/**
 * Whether the files box may ask the learner to sort untyped documents. The material pipeline sorts every file that comes in
 * (waiting, sorting) and shows its own "Try again" when it stops, so the ask is only for what it finished without placing.
 * `receipts` null: not read yet, so no ask yet (it must not flash and vanish).
 */
export function sortAskWanted(unplaced: number, receipts: readonly { next: { kind: ReceiptNext["kind"] } }[] | null): boolean {
	return unplaced > 0 && receipts !== null && !receipts.some((r) => r.next.kind === "working" || r.next.kind === "failed");
}
