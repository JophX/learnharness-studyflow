/**
 * C10: what course setup writes to StudyFlow's course passport after the learner's yes: one part per plan module, each with a `ref` so the module stays tied to
 * its node (DESIGN 2.4, S02). Pure. The port that sends it is src/server/studyflow.ts; its field names follow StudyFlow's
 * `passport_apply_patch` once S01/S02 are deployed, and change only in `studyflowPort`.
 */
import type { CoursePlan } from "./contracts/course-plan.ts";

export interface PassportItem {
	ref: string;
	name: string;
	kind: "module" | "step";
	hours?: number;
	due?: string;
	/** Module refs this part comes after. */
	after?: string[];
}
/** A module tied to a part StudyFlow already holds: StudyFlow keeps the part (id, hours, status, dates); nothing about it is written. */
export interface PartLink {
	/** Our tie for the module (`moduleRef`). */
	ref: string;
	/** The id of StudyFlow's part. */
	partId: string;
	/** The part as StudyFlow has it when the preview was made (name, done), for the preview. */
	name: string;
	done: boolean;
}
export interface PassportPatch {
	course: string;
	/** StudyFlow's course code (its passport id), from the folder. */
	courseId?: string;
	title: string;
	examDate?: string;
	/** Only the modules with no matching part in StudyFlow; they are added as new parts. */
	items: PassportItem[];
	/** The modules that cover a part StudyFlow already holds; written nowhere, only recorded in the plan. */
	links?: PartLink[];
}
export interface DryRun {
	ok: boolean;
	summary: string;
	warnings: string[];
}
export interface ApplyResult {
	courseId: string;
	nodes: { ref: string; nodeId: string }[];
}
/** The seam to StudyFlow: previewed first, then written once. */
export interface StudyflowPort {
	/** Reads (never writes) the parts the course's passport already holds; null when the course has no passport. Optional: a port without it plans without StudyFlow's parts. */
	parts?(courseId: string): Promise<ExistingPart[] | null>;
	dryRun(patch: PassportPatch): Promise<DryRun>;
	apply(patch: PassportPatch, idempotencyKey: string): Promise<ApplyResult>;
}

/** One study part StudyFlow already holds for the course, as the planner sees it. */
export interface ExistingPart {
	id: string;
	name: string;
	/** The item it sits under ("Written exam", an assignment). */
	item: string;
	/** Where StudyFlow got it from: "ai", "ingest", "user". */
	origin: string;
	kind: string;
	hours?: number;
	done: boolean;
	/** YYYY-MM-DD, StudyFlow's own date. */
	dueBy?: string;
}

const dayOf = (v: unknown): string | undefined => {
	const d = typeof v === "number" ? new Date(v) : typeof v === "string" && v ? new Date(v) : undefined;
	return d && !Number.isNaN(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : undefined;
};

/** The study parts of a course passport (get_passports `passport`): the leaves under each of its items. Pure. */
export function partsOfPassport(root: unknown): ExistingPart[] {
	type N = { id?: unknown; name?: unknown; origin?: unknown; kind?: unknown; state?: unknown; dueBy?: unknown; estimate?: { hours?: unknown }; children?: unknown };
	const kids = (n: N): N[] => (Array.isArray(n.children) ? (n.children as N[]) : []);
	const out: ExistingPart[] = [];
	const leaves = (n: N, item: string) => {
		if (kids(n).length) return kids(n).forEach((c) => leaves(c, item));
		if (typeof n.id !== "string") return;
		const hours = typeof n.estimate?.hours === "number" ? n.estimate.hours : undefined;
		const due = dayOf(n.dueBy);
		out.push({ id: n.id, name: String(n.name ?? n.id), item, origin: String(n.origin ?? ""), kind: String(n.kind ?? "part"), ...(hours !== undefined ? { hours } : {}), done: n.state === "done", ...(due ? { dueBy: due } : {}) });
	};
	for (const item of kids((root ?? {}) as N)) for (const c of kids(item)) leaves(c, String(item.name ?? item.id ?? ""));
	return out;
}

export const moduleRef = (slug: string, moduleId: string) => `hx:${slug}:${moduleId}`;

export function passportPatchOf(plan: CoursePlan, slug: string, courseId?: string, parts: readonly ExistingPart[] = []): PassportPatch {
	const modules: PassportItem[] = plan.modules.filter((m) => !m.studyflowPart).map((m) => ({
		ref: moduleRef(slug, m.id),
		name: m.title,
		kind: "module" as const,
		hours: Math.round((m.skills.reduce((a, s) => a + s.plannedMin, 0) / 60) * 10) / 10,
		...(m.targetDate ? { due: m.targetDate } : {}),
		...(m.requires.length ? { after: m.requires.map((r) => moduleRef(slug, r)) } : {}),
	}));
	const links = plan.modules.flatMap((m) => (m.studyflowPart ? [{ ref: moduleRef(slug, m.id), partId: m.studyflowPart, name: parts.find((p) => p.id === m.studyflowPart)?.name ?? m.studyflowPart, done: parts.find((p) => p.id === m.studyflowPart)?.done ?? false }] : []));
	return { course: slug, ...(courseId ? { courseId } : {}), title: plan.title, items: modules, ...(links.length ? { links } : {}) };
}

/** What the dry run says first: how many modules are tied to StudyFlow's own parts and how many are new. */
export const linkSummary = (patch: PassportPatch): string => {
	const linked = patch.links?.length ?? 0;
	return `${linked} module${linked === 1 ? "" : "s"} linked to your existing StudyFlow parts, ${patch.items.length} added.`;
};
