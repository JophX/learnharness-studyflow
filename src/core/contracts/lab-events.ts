/**
 * Lab events on the wire (docs/LESSON_ARCHITECTURE.md 5.5). The frame validates each message (known kind, at most 2 KB,
 * at most 20 a second); the server validates again, because the route is a door of its own. One batch is the few events
 * the frame collected in 5 seconds, or the gate answer that ended a wait.
 */
import { parseLabEvent, type LabEvent } from "../lab-kit/kit.ts";

export type { LabEvent };
export const MAX_BATCH_EVENTS = 100;
export const MAX_BATCH_BYTES = 64 * 1024;

export interface LabEventBatch { events: LabEvent[]; dropped: number }

/** Reads a request body into the events that pass the same door as the frame's; the rest are counted, never stored. "say" is the NOW line for Listen and is never stored. */
export function parseLabEventBatch(body: unknown): LabEventBatch | null {
	const list = (body as { events?: unknown } | null)?.events;
	if (!Array.isArray(list)) return null;
	const events: LabEvent[] = [];
	let dropped = 0;
	for (const raw of list.slice(0, MAX_BATCH_EVENTS)) {
		const lab = (raw as { lab?: unknown } | null)?.lab;
		const e = typeof lab === "string" && lab.length <= 80 ? parseLabEvent(raw, lab) : null;
		if (!e || e.kind === "say") dropped++;
		else events.push(e);
	}
	return { events, dropped: dropped + Math.max(0, list.length - MAX_BATCH_EVENTS) };
}

/** A batch holds a gate answer: the one thing that starts a turn. */
export const hasGateAnswer = (events: readonly LabEvent[]): boolean => events.some((e) => e.kind === "gate");
