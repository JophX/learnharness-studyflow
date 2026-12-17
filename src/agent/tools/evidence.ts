import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { ChatStore } from "../../core/ports.ts";
import { getPlan } from "../../store/folders.ts";
import { conceptResolver } from "../../store/concepts.ts";
import { libraryConcepts } from "../../store/library.ts";
import { conceptUnit, linkUnit } from "../../store/learner.ts";
import { learnerModel } from "../../server/learner-model.ts";
import type { ItemKind, Level } from "../../core/bkt.ts";
import { answerKey, observe, type Target } from "../../store/observe.ts";

/** What an old idea gets when a new answer needed it: half an observation (E11's credit). */
const USES_WEIGHT = 0.5;

/**
 * B03: how the teacher records an answer it judged itself (a free answer, a worked step), against the skill it tests.
 * Multiple-choice quizzes need no call: code grades them and the server reads the verdict from the transcript.
 */
const evidenceInput = Type.Object({
	skill: Type.String({ minLength: 1, description: "The skill id the question tested, for example m4.k3. In a session without a course plan (a concept lesson, a loose question) give the concept's name instead." }),
	correct: Type.Boolean({ description: "Your verdict on their answer." }),
	hinted: Type.Optional(Type.Boolean({ description: "True if you gave a hint, a worked step or the answer's shape before they answered. A right answer after a hint counts as a miss." })),
	item: Type.String({ minLength: 1, description: "What you asked, in a few words. Two answers to the same question count as one item." }),
	kind: Type.Optional(Type.Union([Type.Literal("free"), Type.Literal("number"), Type.Literal("choice")], { description: "free: they wrote or said it (default). number: a number they computed. choice: they picked from options." })),
	misconception: Type.Optional(Type.String({ description: "When wrong: the wrong idea they showed, in their words." })),
	gap: Type.Optional(Type.String({ description: "When wrong or unsure: what is missing, for example a prerequisite they never met." })),
	uses: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description: "Old ideas the answer needed, when it used something learned earlier (a concept name, or a skill id of this course). They are credited too, and so is the bond between each and this skill." })),
	level: Type.Optional(Type.Union([Type.Literal("recall"), Type.Literal("apply"), Type.Literal("explain"), Type.Literal("connect"), Type.Literal("transfer")], { description: "How deep the question asked them to go, if you know." })),
});

/** What the learner model now says of the unit, from judged answers only (any course): its level, how sure, what is open. */
function verdictLine(folder: string, unit: string): string {
	const model = learnerModel();
	const k = model.unit(folder, unit);
	const own = model.record(folder, unit);
	const open = own?.issues.length ?? 0;
	return `${k.level} (${Math.round((own?.p ?? 0) * 100)}% sure they hold it from judged answers; ${k.why}${open ? `; open: ${open}` : ""}).`;
}

/** A concept lesson's verdict: the target is the concept unit, named as the one resolver names it (in the session's course, else the whole library). */
function recordConcept(folder: string | undefined, answer: string | undefined, a: { skill: string; correct: boolean; hinted: boolean | undefined; item: string; kind: ItemKind | undefined; misconception: string | undefined; gap: string | undefined; uses: string[] | undefined; level: Level | undefined }, chatId: string): string {
	const resolve = conceptResolver(folder);
	const name = resolve(a.skill);
	const targets: Target[] = [{ folder: "@concept", unit: name, role: "primary", weight: 1 }];
	for (const raw of [...new Set(a.uses ?? [])]) {
		const old = resolve(raw);
		if (old === name) continue;
		targets.push({ folder: "@concept", unit: old, role: "required", weight: USES_WEIGHT });
		const lu = linkUnit(name, old);
		targets.push({ folder: lu.folder, unit: lu.skill, role: "link", weight: 1 });
	}
	observe({ source: "teacher", item: a.item, correct: a.correct, ...(answer ? { answer } : {}), ...(a.hinted ? { hinted: a.hinted } : {}), ...(a.kind ? { kind: a.kind } : {}), ...(a.level ? { level: a.level } : {}), ...(chatId ? { ref: chatId } : {}), ...(folder ? { folder } : {}), ...(a.misconception ? { issue: { kind: "misconception" as const, text: a.misconception } } : a.gap ? { issue: { kind: "gap" as const, text: a.gap } } : {}), targets });
	return `${name} (concept): ${verdictLine("@concept", name)}`;
}

export function evidenceTools(ctx: { chatId: string; chatStore: Pick<ChatStore, "getChat"> }): Record<string, AgentTool<any>> {
	return {
		evidence: {
			name: "evidence",
			label: "evidence",
			description: "Record your verdict on an answer you judged yourself, against the skill it tests. Call it after judging each such answer, before your next question.",
			parameters: evidenceInput,
			execute: serverExecute("evidence", evidenceInput, async ({ skill, correct, hinted, item, kind, misconception, gap, uses, level }): Promise<string> => {
				const chat = ctx.chatStore.getChat(ctx.chatId);
				const folder = chat?.folder;
				// The answer judged: a mind_note on the same answer writes no second row (store/observe.ts answerKey).
				const answer = answerKey(ctx.chatId, chat?.messages as never);
				const plan = folder ? getPlan(folder) : null;
				const ids = plan ? plan.modules.flatMap((m) => m.skills.map((s) => s.id)) : [];
				// No plan, or a name that is no skill of it but is a concept of the library: the concept unit itself is the target.
				const known = new Set(libraryConcepts().concepts.map((c) => c.name));
				if (!plan || (!ids.includes(skill) && known.has(conceptResolver(folder)(skill)))) return recordConcept(folder, answer, { skill, correct, hinted, item, kind, misconception, gap, uses, level }, ctx.chatId);
				if (!folder || !ids.includes(skill)) return `There is no skill ${skill} in this course. Its skills: ${ids.slice(0, 40).join(", ")}${ids.length > 40 ? ", ..." : ""}.`;
				const nameOf = (id: string) => plan.modules.flatMap((m) => m.skills).find((s) => s.id === id)?.concepts[0] ?? id;
				const targets: Target[] = [{ folder, unit: skill, role: "primary", weight: 1 }];
				for (const raw of [...new Set(uses ?? [])]) {
					const isSkill = ids.includes(raw);
					const cu = conceptUnit(raw);
					const old: { folder: string; unit: string } = isSkill ? { folder, unit: raw } : { folder: cu.folder, unit: cu.skill };
					if (old.folder === folder && old.unit === skill) continue;
					targets.push({ ...old, role: "required", weight: USES_WEIGHT });
					const lu = linkUnit(nameOf(skill), isSkill ? nameOf(raw) : raw);
					targets.push({ folder: lu.folder, unit: lu.skill, role: "link", weight: 1 });
				}
				observe({ source: "teacher", item, correct, ...(answer ? { answer } : {}), ...(hinted ? { hinted } : {}), ...(kind ? { kind } : {}), ...(level ? { level } : {}), ...(ctx.chatId ? { ref: ctx.chatId } : {}), ...(misconception ? { issue: { kind: "misconception" as const, text: misconception } } : gap ? { issue: { kind: "gap" as const, text: gap } } : {}), targets });
				return `${skill}: ${verdictLine(folder, skill)}`;
			}),
		},
	};
}
