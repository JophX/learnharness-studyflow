/**
 * THE ONE ANSWER to "what banner does this chat owe the learner right now?" (9 Nov 2026, F-D-01). The GET route and the
 * chat page's own server render both ask it, so a reload never differs from a poll: a retained failure first, else the
 * interrupted marker when the record ends in the learner's own message and nothing is running (a server restart or a
 * crash killed the turn: the registry lives in memory, so a dead process leaves no live turn behind it).
 * The page used to read only turnFailure, so a reload after a restart showed a bare user message and no way forward.
 */
import { endsUnanswered, INTERRUPTED_REPLY_MESSAGE } from "../core/input-events.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { compactionInFlight } from "./compaction.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { turnFailure } from "./turn-runs.ts";

export function pendingTurnError(chatId: string, messages: readonly LhMessage[]): string | undefined {
	const failure = turnFailure(chatId);
	if (failure !== undefined) return failure;
	if (isTurnRunning(chatId) || compactionInFlight(chatId)) return undefined;
	return endsUnanswered(messages) ? INTERRUPTED_REPLY_MESSAGE : undefined;
}
