import * as fs from "node:fs";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { ChatStore } from "../../core/ports.ts";
import { validatePlan, type CoursePlan, type Skill } from "../../core/contracts/course-plan.ts";
import { slugForTitle, getFolder, getPlan, savePlan, writeCourseV2 } from "../../store/folders.ts";
import { pythonLibs } from "./labs.ts";

/**
 * B02: the course plan v2 tools. `course_write` takes the whole CoursePlan as JSON, checks it (the structure by
 * validatePlan, the experiences by the checks the text plan had: addresses, paths, libraries, variety) and gives the
 * problems back so the planner fixes and retries. `module_expand` adds lessons, and optionally refined skills, to one
 * module when it starts. Parameters are JSON in a string on purpose: models sometimes write nested arrays as
 * malformed JSON, and a string lets the tool say what is wrong with it.
 */

const WEB_KINDS = new Set(["read", "watch", "explore", "observe"]);
const LIBS = ["scipy", "sympy", "pandas", "torch"];

type Loose = { id?: string; brief?: { experiences?: { id?: string; kind?: string; url?: string; path?: string; docId?: string; title?: string; before?: string; steps?: string[]; deliverable?: string }[] } };

/** What is wrong with a plan's experiences, in words the planner can act on. Checks the addresses and paths they cite. */
export async function experienceProblems(plan: CoursePlan, fetchLike: typeof fetch = fetch, libs?: string): Promise<string[]> {
	const modules = (Array.isArray(plan?.modules) ? plan.modules : []) as Loose[];
	const problems: string[] = [];
	const firstKinds: (string | undefined)[] = [];
	const kinds = new Set<string>();
	let anyUrl = false;
	const texts: string[] = [];
	for (const m of modules) {
		const ex = Array.isArray(m.brief?.experiences) ? m.brief!.experiences! : [];
		if (!ex.length) problems.push(`${m.id}: no experience. Every module is built around one moment where the idea stops being words: give brief.experiences at least one.`);
		firstKinds.push(ex[0]?.kind);
		for (const e of ex) {
			if (e.kind) kinds.add(e.kind);
			if (e.url) anyUrl = true;
			if (WEB_KINDS.has(e.kind ?? "") && !e.url && !e.docId && !e.path) problems.push(`${m.id}: the ${e.kind} experience "${e.id ?? e.title}" is something real, so it must give its full https:// address, or a docId or path.`);
			const text = [e.title, e.before, e.deliverable, ...(Array.isArray(e.steps) ? e.steps : []), e.url, e.path].filter(Boolean).join("\n");
			texts.push(text);
			if (libs) {
				for (const lib of LIBS) {
					if (!libs.includes(lib) && new RegExp(`\\b${lib}\\b`, "i").test(text)) problems.push(`${m.id}: ${lib} is not installed and nothing can be installed. The Python here has: ${libs}.`);
				}
			}
			if (e.path && /^[A-Za-z]:[\\/]/.test(e.path) && !fs.existsSync(e.path)) problems.push(`The path ${e.path} does not exist.`);
		}
	}
	if (modules.length >= 5 && !anyUrl) {
		problems.push("No module sends them to see anything real outside the app. Give at least one experience a real article, visualization, tool or dataset, with its full https:// address in url.");
	}
	if (modules.length >= 5 && kinds.size < 3) {
		problems.push("Almost every experience is the same kind. Ask what would mean the most for each idea, and use at least 3 different kinds across the course.");
	}
	for (let i = 3; i < firstKinds.length; i++) {
		if (firstKinds[i] && firstKinds[i] === firstKinds[i - 1] && firstKinds[i] === firstKinds[i - 2] && firstKinds[i] === firstKinds[i - 3]) {
			problems.push(`${modules[i - 3]!.id} to ${modules[i]!.id} are all "${firstKinds[i]}". Change at least one.`);
			break;
		}
	}
	const all = texts.join("\n");
	for (const p of new Set(all.match(/\b[A-Za-z]:\\[^\s,;`"')]+/g) ?? [])) {
		const clean = p.replace(/[.:]\d*$/, "").replace(/\.$/, "");
		if (!fs.existsSync(clean) && !problems.includes(`The path ${clean} does not exist.`)) problems.push(`The path ${clean} does not exist.`);
	}
	for (const url of new Set(all.match(/https?:\/\/[^\s,;`"')\]]+/g) ?? [])) {
		try {
			const res = await fetchLike(url, { redirect: "follow", signal: AbortSignal.timeout(12_000), headers: { "User-Agent": "learning-app-link-check" } });
			// A site refusing automated clients says nothing about the page, so only "gone" counts.
			if (res.status === 404 || res.status === 410) problems.push(`${url} does not exist (${res.status}). Find the real address with research.`);
		} catch {
			problems.push(`${url} could not be reached. Find a working address with research.`);
		}
	}
	return problems;
}

/** All problems of a plan: its structure and its experiences. */
export async function planProblems(plan: unknown, fetchLike: typeof fetch = fetch, libs?: string): Promise<string[]> {
	const structure = validatePlan(plan);
	const experiences = plan && typeof plan === "object" ? await experienceProblems(plan as CoursePlan, fetchLike, libs) : [];
	return [...structure, ...experiences];
}

const parseJson = (raw: string): { ok: true; value: unknown } | { ok: false; error: string } => {
	try { return { ok: true, value: JSON.parse(raw) }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
};
const notSaved = (problems: string[], retry: string) => `Not saved. Fix these and call ${retry} again:\n${problems.map((p) => `- ${p}`).join("\n")}`;

const courseInput = Type.Object({
	title: Type.String({ minLength: 1 }),
	goal: Type.Optional(Type.String({ description: "The goal in the learner's words. Defaults to the plan's goal statement." })),
	hoursPerDay: Type.Optional(Type.Number()),
	why: Type.Optional(Type.String({ description: "Why this order, for this learner, including which of their existing knowledge it builds on." })),
	plan: Type.String({ minLength: 1, description: "The whole CoursePlan v2 as one JSON object in this string: version 2, kind, title, goal, modules (each with skills, brief, requires, supports), examSpine, mocks, gradeLadder, depthBranches, lectures, assumptions, risks, revisions. Skill ids are \"<moduleId>.k<n>\", their statements start with \"can\", and each takes 5 to 30 minutes." }),
});
const expandInput = Type.Object({
	module: Type.String({ minLength: 1, description: "The module id, for example m4." }),
	lessons: Type.String({ minLength: 1, description: "JSON list of lessons: [{ \"id\": \"m4-a\", \"title\": \"...\", \"skills\": [\"m4.k1\"], \"plannedMin\": 40 }]. Together they cover every skill of the module." }),
	skills: Type.Optional(Type.String({ description: "JSON list of the module's refined skills (the same shape as in the plan), replacing its skills. Keep the ids other modules rely on, and keep the module's total exam weight." })),
});

export function coursePlanTools(ctx: { chatId: string; chatStore: Pick<ChatStore, "getChat" | "setFolder"> }): Record<string, AgentTool<any>> {
	return {
		course_write: {
			name: "course_write",
			label: "course_write",
			description: "Create a course plan, or rewrite one when what you learn about the learner changes the path. The whole plan is replaced, as one CoursePlan v2 JSON object; lesson progress is kept. This session is filed in the course's folder.",
			parameters: courseInput,
			execute: serverExecute("course_write", courseInput, async (course): Promise<string> => {
				const slug = slugForTitle(course.title);
				const planner = ctx.chatStore.getChat(ctx.chatId)?.planner;
				// Designing a new course is Opus's job; a teacher may still revise one.
				if (!planner && !(getFolder(slug)?.lessons.length)) {
					return "Not saved: a new course is designed in a course session, which runs on Opus. Answer what they asked here; if they want a whole course on the topic, call create_course, which makes it for them (do not send them to the sidebar).";
				}
				const parsed = parseJson(course.plan);
				if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
					return notSaved([`plan must be one CoursePlan v2 JSON object (${parsed.ok ? "this is not an object" : parsed.error}). The old one-line-per-lesson text is no longer accepted.`], "course_write");
				}
				const plan = parsed.value as CoursePlan;
				const problems = await planProblems({ ...plan, course: slug }, fetch, pythonLibs());
				if (problems.length) return notSaved(problems, "course_write");
				const revisions = plan.revisions.length ? plan.revisions : [{ at: new Date().toISOString(), by: planner ? ("opus" as const) : ("sonnet" as const), reason: "course_write", summary: `${plan.modules.length} modules` }];
				ctx.chatStore.setFolder(ctx.chatId, writeCourseV2({ title: course.title, ...(course.goal ? { goal: course.goal } : {}), ...(course.hoursPerDay ? { hoursPerDay: course.hoursPerDay } : {}), ...(course.why ? { why: course.why } : {}), plan: { ...plan, revisions }, ...(planner ? { designChatId: ctx.chatId } : {}) }));
				return `Saved "${course.title}".`;
			}),
		},
		module_expand: {
			name: "module_expand",
			label: "module_expand",
			description: "When a module starts, add its lessons to the course plan, and refine its skills if you can see them more finely now. The lessons must cover every skill of the module.",
			parameters: expandInput,
			execute: serverExecute("module_expand", expandInput, async ({ module: id, lessons: rawLessons, skills: rawSkills }): Promise<string> => {
				const slug = ctx.chatStore.getChat(ctx.chatId)?.folder;
				const plan = slug ? getPlan(slug) : null;
				if (!slug || !plan) return "This session is not inside a course with a plan. Call course_read for the courses.";
				const index = plan.modules.findIndex((m) => m.id === id);
				if (index < 0) return `There is no module ${id} in this course. Its modules: ${plan.modules.map((m) => m.id).join(", ")}.`;
				const lessons = parseJson(rawLessons);
				if (!lessons.ok || !Array.isArray(lessons.value)) return notSaved([`lessons must be a JSON list (${lessons.ok ? "this is not a list" : lessons.error}).`], "module_expand");
				const refined = rawSkills === undefined ? undefined : parseJson(rawSkills);
				if (refined && (!refined.ok || !Array.isArray(refined.value))) return notSaved([`skills must be a JSON list (${refined.ok ? "this is not a list" : refined.error}).`], "module_expand");

				const mod = plan.modules[index]!;
				const skills = (refined ? (refined as { value: Skill[] }).value : mod.skills);
				const next = (lessons.value as NonNullable<typeof mod.lessons>);
				const problems: string[] = [];
				if (refined) {
					const before = mod.skills.reduce((a, s) => a + s.examWeight, 0);
					const after = skills.reduce((a, s) => a + (typeof s?.examWeight === "number" ? s.examWeight : 0), 0);
					if (before > 0 && Math.abs(after - before) > 0.02) problems.push(`The refined skills change the module's exam weight from ${before.toFixed(2)} to ${after.toFixed(2)}. Divide the same weight among them.`);
				}
				const covered = new Set(next.flatMap((l) => (Array.isArray(l?.skills) ? l.skills : [])));
				const uncovered = skills.filter((s) => s?.id && !covered.has(s.id)).map((s) => s.id);
				if (uncovered.length) problems.push(`The lessons do not cover ${uncovered.join(", ")}. Every skill of the module is taught by at least one lesson.`);
				const taken = new Set(plan.modules.flatMap((m) => (m.id === id ? [] : [m.id, ...(m.lessons ?? []).map((l) => l.id)])));
				const seen = new Set<string>();
				for (const l of next) {
					if (l?.id && (taken.has(l.id) || seen.has(l.id))) problems.push(`The lesson id ${l.id} is already used. Lesson ids are unique across the course.`);
					if (l?.id) seen.add(l.id);
				}
				const revision = { at: new Date().toISOString(), by: "sonnet" as const, reason: "module_expand", summary: `${id}: ${next.length} lesson${next.length === 1 ? "" : "s"}, ${skills.length} skills` };
				const updated: CoursePlan = { ...plan, modules: plan.modules.map((m, i) => (i === index ? { ...m, skills, lessons: next } : m)), revisions: [...plan.revisions, revision] };
				problems.push(...validatePlan(updated).filter((p) => !problems.some((q) => q.includes(p))));
				if (problems.length) return notSaved(problems, "module_expand");
				savePlan(slug, updated);
				return `Saved. ${id}: ${next.length} lesson${next.length === 1 ? "" : "s"}, ${skills.length} skills.`;
			}),
		},
	};
}
