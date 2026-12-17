/**
 * Retention from evidence (rules 29, 30, 40, 41): gathers each course concept's unit (@concept) as the learner model knows it (p from
 * judged answers only: a claim never makes it worth keeping), the work and exams that need it, and what builds on it, then lets
 * core/retention.ts decide what is due, coming up or fading.
 */
import { allSkills } from "../core/contracts/course-plan.ts";
import { nextUse } from "../core/anchor-match.ts";
import { retentionPlan, type RetentionInput, type RetentionPlan } from "../core/retention.ts";
import { shownCourseName } from "../core/course-name.ts";
import { daysUntil } from "../core/study-dates.ts";
import { holdOf } from "../core/unit-state.ts";
import type { ConceptSummary } from "../core/contracts.ts";
import { conceptResolver } from "../store/concepts.ts";
import { getPlan, listFolders } from "../store/folders.ts";
import { learnerModel } from "./learner-model.ts";
import { retentionChoices } from "../store/retention-choice.ts";

export function retentionInputs(index: ReadonlyMap<string, ConceptSummary>, now = new Date()): RetentionInput[] {
	const folders = listFolders();
	const canon = conceptResolver();
	const examDays = new Map(folders.flatMap((f) => (f.examDate ? [[f.slug, daysUntil(f.examDate, now)] as const] : [])));
	// Dated needs per concept: StudyFlow's work through the plan's anchors, and the exam.
	const needs = new Map<string, { date: string; what: string }[]>();
	const addNeed = (name: string, n: { date: string; what: string }) => needs.set(name, [...(needs.get(name) ?? []), n]);
	for (const f of folders) {
		const plan = getPlan(f.slug);
		const days = examDays.get(f.slug);
		const examDate = f.examDate && days !== undefined && days >= 0 ? f.examDate.slice(0, 10) : undefined;
		const use = plan ? nextUse(plan, plan.lectures, now) : new Map();
		for (const s of plan ? allSkills(plan) : []) {
			const u = use.get(s.id);
			const what = u ? (plan!.lectures.find((a) => a.unit === u.anchor)?.title ?? u.anchor) : undefined;
			for (const raw of s.concepts) {
				const name = canon(raw);
				if (u && what) addNeed(name, { date: u.date, what });
				if (examDate) addNeed(name, { date: examDate, what: `the ${shownCourseName(f)} exam` });
			}
		}
		// The exam needs an idea only when the course's own material holds it; a term from a coursework chat is not exam material.
		if (examDate) for (const c of index.values()) if ((c.folders ?? []).includes(f.slug) && (c.docs?.length ?? 0) > 0) addNeed(c.name, { date: examDate, what: `the ${shownCourseName(f)} exam` });
	}
	const choices = retentionChoices();
	const model = learnerModel({ now });
	const out: RetentionInput[] = [];
	for (const c of index.values()) {
		if (!c.folders?.length) continue; // background notes about the person are not course concepts
		// Its own record as the model reads it: judged rows only, and its memory card.
		const rec = model.record("@concept", c.name);
		if (!rec) continue;
		const shown = model.unit("@concept", c.name).shown;
		const hold = holdOf(rec);
		const own = [...new Map((needs.get(c.name) ?? []).map((n) => [`${n.date}|${n.what}`, n])).values()];
		const days = c.folders.flatMap((f) => (examDays.has(f) ? [examDays.get(f)!] : []));
		const upcoming = days.filter((d) => d >= 0);
		out.push({
			name: c.name, folders: c.folders, p: shown?.p ?? 0,
			...(hold ? { hold: { stability: hold.stability, from: hold.from } } : {}),
			...(rec.mem?.card.dueAt ? { cardDue: rec.mem.card.dueAt } : {}),
			hasHistory: (rec.mem?.log.length ?? 0) > 0,
			evidenced: (shown?.right ?? 0) > 0,
			needs: own,
			// Over: every course of it has had its exam, and nothing dated still needs it.
			courseOver: own.length === 0 && days.length === c.folders.length && days.every((d) => d < 0),
			...(choices[c.name] ? { decision: choices[c.name]! } : {}),
			dependents: c.links.filter((l) => l.role === "leads-to" && (l.source !== "text" || l.evidence !== "statistical")).length,
			...(upcoming.length ? { examInDays: Math.min(...upcoming) } : {}),
		});
	}
	return out;
}

export function retentionFor(index: ReadonlyMap<string, ConceptSummary>, now = new Date()): RetentionPlan {
	return retentionPlan(retentionInputs(index, now), now);
}
