/**
 * The plans a course already has, for the companion's context and for start_studying's `plan` key (11 Nov: the model names
 * the plan it means; code never guesses one from words). Prepared plans (ready or opening-ready) from the runbook index,
 * with how far the learner got: the furthest state any chat holds on it, else the resume kept in the index.
 */
import type { CompanionPlan } from "../core/companion.ts";
import type { Runbook, RunbookState } from "../core/contracts/runbook.ts";
import { chatStore } from "../store/chats.ts";
import { isExamPlan, readResume, readRunbook, readRunbookIndex } from "../store/runbooks.ts";

export const MAX_PLANS_PER_COURSE = 5;

/** "not started", "step 2 of 5 (stopped at: X), 1 done" or "finished". */
export function progressWords(rb: Runbook, st: RunbookState | null | undefined): string {
	if (!st) return "not started";
	const done = st.done.filter((d) => d !== "opening");
	const total = rb.steps.length;
	if (total && rb.steps.every((s) => st.done.includes(s.id) || st.skipped?.includes(s.id)) && !rb.outline?.length) return "finished";
	const idx = rb.steps.findIndex((s) => s.id === st.at);
	if (!done.length && !st.skipped?.length && idx <= 0) return "not started";
	return `step ${idx >= 0 ? idx + 1 : done.length + 1} of ${total} (stopped at: ${rb.steps[idx]?.title ?? st.at}), ${done.length} done`;
}

export function plansForCourse(slug: string, max = MAX_PLANS_PER_COURSE): CompanionPlan[] {
	try {
		const index = readRunbookIndex(slug);
		const keys = Object.keys(index).filter((l) => index[l]!.status === "ready" || index[l]!.status === "opening-ready");
		if (!keys.length) return [];
		const held = new Map<string, { st: RunbookState; at: number }>(); // runbook key -> the state of its latest-touched chat
		for (const c of chatStore.listChats()) {
			const st = chatStore.getChat(c.id)?.runbook;
			if (!st || !st.key.startsWith(`${slug}/`)) continue;
			const at = Date.parse(c.updatedAt) || 0;
			if (!held.has(st.key) || at > held.get(st.key)!.at) held.set(st.key, { st, at });
		}
		return keys.map((lesson): CompanionPlan | undefined => {
			const rb = readRunbook(slug, lesson);
			if (!rb) return undefined;
			const key = `${slug}/${lesson}`;
			const h = held.get(key);
			const resume = readResume(slug, lesson);
			const touchedMs = Math.max(h?.at ?? 0, Date.parse(index[lesson]!.at) || 0);
			return { key, title: rb.lesson.title, progress: progressWords(rb, h?.st ?? resume), touchedMs, ...(isExamPlan(slug, lesson) ? { exam: true } : {}) };
		}).filter((p): p is CompanionPlan => !!p).sort((a, b) => b.touchedMs - a.touchedMs).slice(0, max);
	} catch { return []; }
}
