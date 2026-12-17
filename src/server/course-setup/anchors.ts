/**
 * D01: the IO side of the anchor map. Reads the folder's documents, skill map and plan, ties the dated items to them
 * (src/core/anchor-match.ts) and stores the result in the plan's `lectures` (the rename to `anchors` is deferred).
 */
import * as fs from "node:fs";
import { docSkillsFromMap, matchAnchors, nextUse, type AnchorDoc, type AnchorEvent } from "../../core/anchor-match.ts";
import { moduleNeedBy, withNeedBy } from "../../core/need-by.ts";
import type { PlanAnchor } from "../../core/contracts/course-plan.ts";
import { docTextPath, studyDocs } from "../../store/library.ts";
import { readPlanFile, writePlanFile } from "../../store/plans.ts";
import { readSkillMap, type SkillMap } from "./skill-map.ts";

export interface AnchorDeps {
	docs?: readonly AnchorDoc[];
	skillMap?: Pick<SkillMap, "skills"> | null;
	now?: Date;
}

const head = (id: string) => {
	try { return fs.readFileSync(docTextPath(id), "utf8").slice(0, 2000); } catch { return ""; }
};

/** The folder's dated items tied to their documents and units. `leftover` lists the ones code could not tie, for the background model. */
export function buildAnchors(folder: string, events: readonly AnchorEvent[], deps: AnchorDeps = {}): { anchors: PlanAnchor[]; leftover: string[] } {
	const plan = readPlanFile(folder);
	const docs = deps.docs ?? studyDocs(folder).map((d) => ({ id: d.id, title: d.title, fileName: d.fileName, text: head(d.id) }));
	const map = deps.skillMap === undefined ? readSkillMap(folder) : deps.skillMap;
	const docSkills = plan ? docSkillsFromMap(map, plan) : new Map<string, string[]>();
	return matchAnchors({ events, docs, docSkills, existing: plan?.lectures ?? [] });
}

/** Writes the anchors into the plan, replacing entries of the same event and keeping the rest. False when the folder has no plan. */
export function saveAnchors(folder: string, anchors: readonly PlanAnchor[]): boolean {
	const plan = readPlanFile(folder);
	if (!plan) return false;
	const ids = new Set(anchors.map((a) => a.eventId).filter(Boolean));
	const kept = plan.lectures.filter((l) => !l.eventId || !ids.has(l.eventId));
	writePlanFile(folder, { ...plan, lectures: [...kept, ...anchors] });
	return true;
}

/** D03: stores each work anchor's need-by (first block, else opening) and every module's earliest need in the plan. False when there is no plan. */
export function saveNeedBy(folder: string, starts: readonly { eventId: string; firstBlock?: string; opens?: string }[], now: Date = new Date()): boolean {
	const plan = readPlanFile(folder);
	if (!plan) return false;
	const lectures = plan.lectures.map((l) => {
		const s = starts.find((x) => x.eventId && x.eventId === l.eventId);
		return s ? withNeedBy(l, s) : l;
	});
	const modNeed = moduleNeedBy(plan, nextUse(plan, lectures, now));
	const modules = plan.modules.map((m) => {
		const { needBy: _old, ...rest } = m;
		const by = modNeed.get(m.id);
		return by ? { ...rest, needBy: by } : rest;
	});
	writePlanFile(folder, { ...plan, lectures, modules });
	return true;
}
