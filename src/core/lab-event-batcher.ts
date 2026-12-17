/**
 * The frame's side of P5 (docs/LESSON_ARCHITECTURE.md 5.5): events are collected and sent in one batch every 5 seconds, and
 * at once on a gate answer. Only a gate answer starts a turn (`onGate`, after its batch is stored so the teacher's next
 * turn already holds the whole trace); every other press just waits for the next batch. Browser-safe, timers injectable.
 */
import type { LabEvent } from "./lab-kit/kit.ts";

export interface LabEventBatcherOptions {
	post: (events: LabEvent[]) => Promise<unknown>;
	onGate: (e: LabEvent) => void;
	flushMs?: number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (t: unknown) => void;
}

export function createLabEventBatcher(o: LabEventBatcherOptions) {
	const setT = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
	const clearT = o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
	let queue: LabEvent[] = [];
	let timer: unknown = null;
	const flush = async (): Promise<void> => {
		if (timer !== null) { clearT(timer); timer = null; }
		if (!queue.length) return;
		const batch = queue;
		queue = [];
		try { await o.post(batch); } catch { /* the trace is best effort: a lost batch never blocks the learner */ }
	};
	return {
		push(e: LabEvent): void {
			if (e.kind === "say") return;
			queue.push(e);
			if (e.kind === "gate") { void flush().then(() => o.onGate(e)); return; }
			if (timer === null) timer = setT(() => { timer = null; void flush(); }, o.flushMs ?? 5000);
		},
		flush,
		dispose(): void { void flush(); },
	};
}

/** What the learner's message says when a gate answer wakes the teacher. */
export const gateAnswerText = (e: LabEvent): string => `My answer to "${String(e.gate)}" in the lab: ${String(e.value)}`;
