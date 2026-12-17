/**
 * Closes the open step by code after a teacher turn (core/step-advance.ts says why). One judge call per turn, in the
 * background (the learner never waits); at most MAX_STEPS steps close per turn, since a learner can cover several at once.
 * Closing is exactly runbook_patch done: same state patch, same closeStep. Never throws; an unreadable or failed verdict
 * leaves the step open (the teacher can still close it itself).
 */
import { withFeature } from "../agent/call-guard.ts";
import { runSubagent } from "../agent/subagents/pi-run.ts";
import type { PiEngine } from "../agent/models.ts";
import type { ChatStore } from "../core/ports.ts";
import { applyRunbookPatch } from "../core/runbook-state.ts";
import { advancePrompt, ADVANCE_SYSTEM, hasLearnerWords, parseAdvance, parseStanding, type StandingAsk } from "../core/step-advance.ts";
import { changeSetting, readPreferences } from "../store/learner-memory.ts";
import { visibleLines } from "../core/transcript-text.ts";
import { runbookFor } from "./runbook-context.ts";
import { closeStep, type CloseDeps } from "./step-close.ts";

export const MAX_STEPS = 3;
export type AdvanceJudge = (system: string, prompt: string) => Promise<string>;

const running = new Set<string>();

export const liveAdvanceJudge = (engine: PiEngine, chatId: string): AdvanceJudge => async (system, prompt) => {
	const { text } = await withFeature("step-advance", `advance:${chatId}`, () => runSubagent([], { role: "extractor", engine, systemPrompt: system, prompt, maxTurns: 1 }));
	return text;
};

/**
 * A standing request the judge read from the learner's latest message, applied through the store change_setting writes.
 * Idempotent: a teacher that already made the same change this turn keeps its own words (nothing is rewritten).
 */
export function applyStanding(ask: StandingAsk, now: Date = new Date()): void {
	try {
		const p = readPreferences(now);
		const words = ask.words || undefined;
		const opts = words ? { words } : {};
		if (ask.kind === "no_quiz" && p.quiz_frequency?.value !== "none") changeSetting("quiz_frequency", "none", opts);
		else if (ask.kind === "shorter" && p.lesson_length?.value !== "short") changeSetting("lesson_length", "short", opts);
		else if (ask.kind === "lift") { if (p.quiz_frequency?.value === "none") changeSetting("quiz_frequency", "default"); if (p.lesson_length?.value === "short") changeSetting("lesson_length", "default"); }
	} catch { /* a preference that cannot be written is the teacher's to call */ }
}

/** Returns the ids of the steps it closed. */
export async function advanceSteps(deps: CloseDeps & { chatStore: Pick<ChatStore, "getChat" | "patchChat">; applyStanding?: (ask: StandingAsk) => void }, chatId: string, judge: AdvanceJudge): Promise<string[]> {
	if (running.has(chatId)) return [];
	running.add(chatId);
	const closed: string[] = [];
	try {
		for (let i = 0; i < MAX_STEPS; i++) {
			const record = deps.chatStore.getChat(chatId);
			const rb = record ? runbookFor(record) : null;
			if (!record?.runbook || !rb) break;
			const at = record.runbook.at;
			const step = rb.steps.find((s) => s.id === at);
			const open = Boolean(step) && !record.runbook.done.includes(at);
			const lines = visibleLines(record.messages);
			if (!hasLearnerWords(lines)) break;
			// One judge call answers both questions; with no open step it is asked only for the standing request, and only once.
			if (!open && i > 0) break;
			let raw = "";
			try { raw = await judge(ADVANCE_SYSTEM, advancePrompt(open ? step : undefined, lines)); } catch { raw = ""; }
			if (i === 0) { const ask = parseStanding(raw); if (ask) (deps.applyStanding ?? applyStanding)(ask); }
			if (!open) break;
			if (parseAdvance(raw) !== true) break;
			// The teacher may have moved or closed the step while the judge ran; the fresh state decides.
			const fresh = deps.chatStore.getChat(chatId);
			if (!fresh?.runbook || fresh.runbook.at !== at || fresh.runbook.done.includes(at)) break;
			// A chat that grew meanwhile does not undo the verdict: the step was done in what the judge read (a slow judge, queued behind the background cap, always finishes after the next turn).
			const res = applyRunbookPatch(rb, fresh.runbook, { action: "done", step: at });
			if (!res.ok) break;
			deps.chatStore.patchChat(chatId, { runbook: res.state });
			closeStep(deps, chatId, rb, at, fresh.runbook, res.state);
			closed.push(at);
		}
	} catch (err) { console.error(`[step-advance ${chatId}] failed:`, err); }
	finally { running.delete(chatId); }
	return closed;
}
