/**
 * C07: a draft skill map from the lecture material, the exam items tagged with its skills, and the blueprint
 * (src/core/blueprint.ts) built from the saved bank and map. A model drafts and tags (one call for the map, one per
 * exam); code checks the ids it used and does all the arithmetic. Saved beside the bank:
 * data/exams/<folder>/skill-map.json and blueprint.json.
 */
import { setupPrompt } from "../../agent/setup-prompts.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { Type, type Static } from "typebox";
import { computeBlueprint, type Blueprint } from "../../core/blueprint.ts";
import type { DocRole } from "../../core/doc-role.ts";
import type { ExamBank, ExamEntry } from "../../core/exam-bank.ts";
import { runSubmitAgent } from "../../agent/subagents/submit-agent.ts";
import type { PiEngine } from "../../agent/models.ts";
import { studyDocs } from "../../store/library.ts";
import { engineForRole } from "../chat-handler.ts";
import { bankPath, examText, readBank, writeBank } from "./exams.ts";

/** The documents that teach the course. Exams and their solutions are not lecture material. */
export const MATERIAL_ROLES: readonly DocRole[] = ["lecture_notes", "lecture_slides", "exercise", "formula_sheet", "reading"];
const MAX_CHARS_PER_DOC = 12_000;
const MAX_CHARS_TOTAL = 80_000;

export interface SkillNode {
	id: string;
	name: string;
	description: string;
	prerequisites: string[];
	sources: { docId: string; title: string }[];
}
export interface SkillMap {
	version: 1;
	folder: string;
	/** A draft until the learner has looked at it. */
	draft: boolean;
	skills: SkillNode[];
	updatedAt: string;
}

const dir = (folder: string) => path.dirname(bankPath(folder));
const mapPath = (folder: string) => path.join(dir(folder), "skill-map.json");
const blueprintPath = (folder: string) => path.join(dir(folder), "blueprint.json");
const promptOf = (name: string) => setupPrompt(name);

function writeJson(file: string, data: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(data, null, 1) + "\n");
	fs.renameSync(tmp, file);
}

export function readSkillMap(folder: string): SkillMap | null {
	try {
		const m = JSON.parse(fs.readFileSync(mapPath(folder), "utf8")) as SkillMap;
		return m.version === 1 && Array.isArray(m.skills) ? m : null;
	} catch {
		return null;
	}
}

// ─── The draft skill map ─────────────────────────────────────────────────

const mapSchema = Type.Object({
	skills: Type.Array(Type.Object({
		id: Type.String({ minLength: 1 }),
		name: Type.String({ minLength: 1 }),
		description: Type.String(),
		prerequisites: Type.Array(Type.String()),
		sources: Type.Array(Type.String()),
	})),
});
type MapAnswer = Static<typeof mapSchema>;

function mapProblems(a: MapAnswer, docIds: ReadonlySet<string>): string[] {
	const ids = new Set<string>();
	const out: string[] = [];
	for (const s of a.skills) {
		if (ids.has(s.id)) out.push(`the id "${s.id}" is used twice`);
		ids.add(s.id);
	}
	for (const s of a.skills) {
		for (const p of s.prerequisites) if (!ids.has(p) || p === s.id) out.push(`${s.id}: the prerequisite "${p}" is not another skill of this map`);
		for (const d of s.sources) if (!docIds.has(d)) out.push(`${s.id}: the source "${d}" is not one of the documents given`);
	}
	return out;
}

export async function draftSkillMap(folder: string, engine: PiEngine | undefined = engineForRole("extractor"), opts: { save?: boolean } = {}): Promise<SkillMap> {
	const docs = studyDocs(folder).filter((d) => d.role && MATERIAL_ROLES.includes(d.role));
	if (!docs.length) throw new Error("No lecture notes, slides or exercises in this folder yet.");
	if (!engine) throw new Error("No model is set up. Choose one in Settings → Agent → Models.");
	let room = MAX_CHARS_TOTAL;
	const parts = docs.map((d) => {
		const text = examText(d.id).slice(0, Math.min(MAX_CHARS_PER_DOC, Math.max(room, 0)));
		room -= text.length;
		return { d, text };
	});
	const docIds = new Set(docs.map((d) => d.id));
	let sentBack = 0;
	const answer = await runSubmitAgent<MapAnswer>({
		role: "extractor",
		toolName: "submit_skill_map",
		toolDescription: "Submit the course's draft skill map, once.",
		parameters: mapSchema,
		fill: (input) => ({ skills: input.skills ?? [] }),
		systemPrompt: promptOf("skill-map.md"),
		prompt: parts.map(({ d, text }) => `=== ${d.id} | ${d.title} | ${d.role}\n${text}`).join("\n\n"),
		engine,
		signal: undefined,
		onStep: () => {},
		neverSubmitted: "The model did not submit the skill map.",
		maxTurns: 4,
		validate: (a) => {
			if (sentBack >= 1) return null;
			const problems = mapProblems(a, docIds);
			if (!problems.length) return null;
			sentBack++;
			return `The skill map has these problems. Fix them and submit again:\n${problems.map((p) => `- ${p}`).join("\n")}`;
		},
	});
	// What is still wrong after the one send-back is dropped, never kept: a prerequisite or source that does not exist.
	const title = new Map(docs.map((d) => [d.id, d.title]));
	const known = new Set(answer.skills.map((s) => s.id));
	const seen = new Set<string>();
	const skills: SkillNode[] = [];
	for (const s of answer.skills) {
		if (seen.has(s.id)) continue;
		seen.add(s.id);
		skills.push({
			id: s.id, name: s.name, description: s.description,
			prerequisites: s.prerequisites.filter((p) => known.has(p) && p !== s.id),
			sources: s.sources.filter((d) => docIds.has(d)).map((docId) => ({ docId, title: title.get(docId)! })),
		});
	}
	const map: SkillMap = { version: 1, folder, draft: true, skills, updatedAt: new Date().toISOString() };
	if (opts.save !== false) writeJson(mapPath(folder), map);
	return map;
}

// ─── Exam items tagged with skills ───────────────────────────────────────

const tagSchema = Type.Object({ items: Type.Array(Type.Object({ id: Type.String(), skills: Type.Array(Type.String()) })) });
type TagAnswer = Static<typeof tagSchema>;

async function tagExam(exam: ExamEntry, map: SkillMap, engine: PiEngine): Promise<void> {
	const ids = new Set(map.skills.map((s) => s.id));
	const itemIds = new Set(exam.items.map((i) => i.id));
	const problems = (a: TagAnswer): string[] => {
		const out: string[] = [];
		for (const t of a.items) {
			if (!itemIds.has(t.id)) out.push(`"${t.id}" is not an item of this exam`);
			const bad = t.skills.filter((s) => !ids.has(s));
			if (bad.length) out.push(`${t.id}: ${bad.map((b) => `"${b}"`).join(", ")} ${bad.length === 1 ? "is" : "are"} not in the skill list`);
		}
		for (const id of itemIds) if (!a.items.some((t) => t.id === id && t.skills.length)) out.push(`${id} has no skill`);
		return out;
	};
	let sentBack = 0;
	const answer = await runSubmitAgent<TagAnswer>({
		role: "extractor",
		toolName: "submit_exam_tags",
		toolDescription: "Submit the skills of each exam item, once.",
		parameters: tagSchema,
		fill: (input) => ({ items: input.items ?? [] }),
		systemPrompt: promptOf("exam-tags.md"),
		prompt: [
			"Skills:",
			...map.skills.map((s) => `${s.id}: ${s.name}${s.description ? ` (${s.description})` : ""}`),
			"",
			`Exam ${exam.date ?? exam.title}, items:`,
			...exam.items.map((i) => `--- ${i.id} (${i.points} p)\n${i.stem === i.text ? i.text : `${i.stem}\n${i.text}`}${i.solution ? `\nSolution: ${i.solution.text.slice(0, 600)}` : ""}`),
		].join("\n"),
		engine,
		signal: undefined,
		onStep: () => {},
		neverSubmitted: "The model did not submit the exam's tags.",
		maxTurns: 4,
		validate: (a) => {
			if (sentBack >= 1) return null;
			const p = problems(a);
			if (!p.length) return null;
			sentBack++;
			return `These tags are refused. Fix them and submit again, using only ids from the skill list:\n${p.map((x) => `- ${x}`).join("\n")}`;
		},
	});
	for (const item of exam.items) {
		const skills = [...new Set(answer.items.find((t) => t.id === item.id)?.skills.filter((s) => ids.has(s)) ?? [])];
		if (skills.length) item.skills = skills;
		else delete item.skills;
	}
}

/** Tags every exam of the bank that still has an untagged item, one model call per exam; saves the bank. */
export async function tagExamBank(folder: string, engine: PiEngine | undefined = engineForRole("extractor")): Promise<ExamBank> {
	const bank = readBank(folder);
	if (!bank?.exams.length) throw new Error("No exam bank for this folder yet.");
	const map = readSkillMap(folder);
	if (!map?.skills.length) throw new Error("No skill map for this folder yet.");
	const todo = bank.exams.filter((e) => e.items.some((i) => !i.skills?.length));
	if (todo.length && !engine) throw new Error("No model is set up. Choose one in Settings → Agent → Models.");
	for (const exam of todo) {
		await tagExam(exam, map, engine!);
		bank.updatedAt = new Date().toISOString();
		writeBank(bank);
	}
	return bank;
}

// ─── The blueprint ───────────────────────────────────────────────────────

export interface SavedBlueprint extends Blueprint {
	folder: string;
	builtAt: string;
	/** The exams it was built from, oldest first. */
	sources: { date?: string; title: string }[];
}

/** The blueprint of the saved bank, with the skills' names. The grade limits are the newest exam's that states them. */
export function buildBlueprint(folder: string): SavedBlueprint {
	const bank = readBank(folder);
	if (!bank?.exams.length) throw new Error("No exam bank for this folder yet.");
	const names = new Map((readSkillMap(folder)?.skills ?? []).map((s) => [s.id, s.name]));
	const exams = bank.exams.map((e) => ({
		id: e.date ?? e.title,
		total: e.totalStated ?? e.check.sum,
		items: e.items.map((i) => ({ points: i.points, skills: (i.skills ?? []).map((s) => names.get(s) ?? s) })),
	}));
	const newest = [...bank.exams].reverse().find((e) => e.thresholds && Object.keys(e.thresholds).length);
	const bp: SavedBlueprint = { ...computeBlueprint(exams, newest?.thresholds), folder, builtAt: new Date().toISOString(), sources: bank.exams.map((e) => ({ ...(e.date ? { date: e.date } : {}), title: e.title })) };
	writeJson(blueprintPath(folder), bp);
	return bp;
}
