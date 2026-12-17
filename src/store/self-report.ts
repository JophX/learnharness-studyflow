/**
 * Claims and the learner's self-report reliability (see core/self-report.ts). A claim is a ledger row with source
 * "self-report", written through observe(); every fold skips it. The reliability is a fold of the ledger (pairs of a
 * claim and the first real answer after it) and is kept in learner/self-report.json, part of the learner profile.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { CLAIM_SOURCE, isClaim } from "../core/bkt.ts";
import { SELF_R } from "../core/know-check.ts";
import { claimedLine, claimPairs, knowledgeView, probeQueue, reliabilityFrom, type ProbeCandidate } from "../core/self-report.ts";
import { allSkills } from "../core/contracts/course-plan.ts";
import { conceptName } from "./concepts.ts";
import { getPlan } from "./folders.ts";
import { skillRecord, skillStates, type SkillRecord } from "./learner.ts";
import { observationLog, observe } from "./observe.ts";
import { statMemo } from "./stat-memo.ts";

const FILE = () => path.join(PATHS.data, "learner", "self-report.json");
const LEDGER = () => path.join(PATHS.data, "learner", "observations.jsonl");

export interface SelfReportProfile { reliability: number; pairs: number; at: string }

/** "I know this" on a concept: a claim row, never a recall grade. */
export function claimConcept(name: string, level: "recall" | "explain" | "apply" = "explain", now = new Date()): void {
	const unit = conceptName(name);
	observe({
		at: now.toISOString(), item: `claim:@concept:${unit}`, source: CLAIM_SOURCE, kind: "free", correct: true, level,
		targets: [{ folder: "@concept", unit, role: "primary", weight: SELF_R }],
	});
}

/** Every (claim, first real answer) pair in the ledger, in order, per unit. */
function ledgerPairs() {
	const rows = new Map<string, Parameters<typeof claimPairs>[0][number][]>();
	for (const l of observationLog()) {
		for (const t of l.targets) {
			if (!isClaim(l) && t.role !== "primary") continue;
			const key = `${t.folder}\u0001${t.unit}`;
			const list = rows.get(key) ?? [];
			list.push({ source: l.source, correct: l.correct, hinted: l.hinted ?? false, ...(l.level ? { level: l.level } : {}), ...(l.issue ? { issue: l.issue } : {}), weight: t.weight, at: l.at, item: l.item, ...(l.basis ? { basis: l.basis } : {}) });
			rows.set(key, list);
		}
	}
	return [...rows.values()].flatMap((r) => claimPairs(r));
}

/** How far to trust this learner's claims: SELF_R until their own pairs say otherwise. Saved to the profile file when it changes. */
export function selfReliability(now = new Date()): number {
	const got = statMemo(LEDGER(), () => { const pairs = ledgerPairs(); return { r: reliabilityFrom(pairs), n: pairs.length }; }, `${LEDGER()}#reliability`);
	try {
		const prev = JSON.parse(fs.readFileSync(FILE(), "utf8")) as Partial<SelfReportProfile>;
		if (prev.reliability === got.r && prev.pairs === got.n) return got.r;
	} catch { /* no profile yet */ }
	if (got.n) {
		try {
			fs.mkdirSync(path.dirname(FILE()), { recursive: true });
			fs.writeFileSync(FILE(), JSON.stringify({ reliability: got.r, pairs: got.n, at: now.toISOString() } satisfies SelfReportProfile, null, 1) + "\n");
		} catch { /* the value is still right; the file is a copy */ }
	}
	return got.r;
}

/** The names the silent probe should weave in for a session: claimed beyond what is shown, among its concepts, plan skills and their prerequisites. */
export function claimedNotShown(record: { folder?: string; concepts: readonly string[] }, max = 3, matters: (concept: string) => boolean = () => true): string[] {
	const reliability = selfReliability();
	const cands: ProbeCandidate[] = [];
	const relevant = new Set<string>();
	const add = (id: string, name: string, rec: SkillRecord | undefined) => {
		if (!rec) return;
		relevant.add(id);
		cands.push({ id, name, view: knowledgeView(rec, reliability) });
	};
	// 8 Nov 2026 (the user): remember every claim, but never quiz them on a random small thing. A session concept is
	// probed only when it matters (the caller says: a course, or a topic that keeps coming up); plan skills always do.
	for (const n of record.concepts) { const u = conceptName(n); if (matters(u)) add(`@concept:${u}`, u, skillRecord("@concept", u)); }
	if (record.folder) {
		const plan = getPlan(record.folder);
		const skills = plan ? allSkills(plan) : [];
		const names = new Set(record.concepts.map(conceptName));
		const mine = skills.filter((s) => (s.concepts ?? []).some((c) => names.has(conceptName(c))));
		const wanted = new Map<string, string>();
		for (const s of mine) {
			wanted.set(s.id, s.statement);
			for (const m of s.map ?? []) wanted.set(m, m.replace(/[-_]+/g, " "));
			for (const r of s.requires ?? []) {
				const q = skills.find((x) => x.id === r);
				wanted.set(r, q?.statement ?? r);
				for (const m of q?.map ?? []) wanted.set(m, m.replace(/[-_]+/g, " "));
			}
		}
		const have = skillStates(record.folder);
		for (const [id, nm] of wanted) add(`${record.folder}:${id}`, nm, have[id]);
	}
	return probeQueue(cands, { relevant, max }).map((c) => c.name);
}
export { claimedLine };
