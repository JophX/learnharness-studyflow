/**
 * THE VISIBLE-REPLY INVARIANT (8 Nov 2026): a chat turn that answers the learner must leave them something to see, or a
 * failure they can retry. Never silence. The first case: Haiku ended with thinking only, and the CLI's own retry was
 * dropped (stream.ts), so a sent message showed nothing. Whatever the cause (a provider quirk, an empty model turn, a
 * dropped stream), the turn's end checks the learner's own view of it: the same projection and the same internal-part
 * rule the chat renders with. Pure and browser-safe.
 */
import type { LhMessage } from "./native-messages.ts";
import { projectView } from "./view.ts";
import { isInternalPart } from "./internal-parts.ts";

/** What the learner reads when a turn left nothing: the ordinary failure banner, with its retry. */
export const NO_REPLY_MESSAGE = "No reply came back. Try again.";

/** A connection that dropped under the model run (the CLI's own MCP or API connection): nothing the learner did, and a fresh run may well work. */
export const CONNECTION_DROPPED = /ECONNRESET|socket connection was closed|socket hang up|EPIPE|ECONNABORTED|fetch failed|network (?:error|connection)/i;

/**
 * What the learner reads for a failed reply: plain words, never the CLI's or the bridge's internals (F-F-05: the banner said
 * "claude CLI refused a harness tool call before MCP admission (studyflow: ECONNRESET ...)"). Other failures keep their text.
 */
export function plainTurnError(raw: string): string {
	if (CONNECTION_DROPPED.test(raw)) return "The connection dropped before the reply came back. Try again.";
	if (/claude CLI|\bMCP\b|harness tool|tool batch|stream-json/i.test(raw)) return "The reply broke off before it was finished. Try again.";
	return raw;
}

/**
 * A failed run worth one automatic retry: its connection dropped (never a cut-off, a refusal or a sign-in problem) before the
 * learner saw anything and before any tool ran, so a second run cannot double text, actions or tokens spent on visible output.
 */
export function retryableFailure(turn: readonly LhMessage[]): boolean {
	const assistants = turn.filter((m) => m.role === "assistant");
	const last = assistants[assistants.length - 1];
	if (!last || last.stopReason !== "error" || !CONNECTION_DROPPED.test(last.errorMessage ?? "")) return false;
	if (turn.some((m) => m.role === "toolResult")) return false; // something ran
	return assistants.every((m) => m.content.every((b) => b.type !== "text" || !b.text.trim()));
}

/** True when this turn's new messages show the learner nothing: no prose, no card, no question, no reported failure. */
export function leavesLearnerNothing(turn: readonly LhMessage[]): boolean {
	const assistants = turn.filter((m) => m.role === "assistant");
	if (assistants.length === 0) return false; // nothing ran (an abort, a steer that only queued): not this check's case
	// A failed or stopped response already shows its own banner.
	if (assistants.some((m) => m.stopReason === "error" || m.stopReason === "aborted")) return false;
	return !projectView(turn).some((view) =>
		view.role === "assistant" && view.parts.some((part) => !isInternalPart(part) && part.type !== "step-start" && !(part.type === "text" && !part.text?.trim())),
	);
}

/** What the learner reads after pressing Stop: every turn ends visibly (a reply, "stopped", or "interrupted"). */
export const STOPPED_REPLY_MESSAGE = "Stopped.";

/** The record's last turn was stopped by the learner (an aborted assistant at the tail; plan blocks do not count). A
 * stopped turn keeps its partial text but used to show nothing about having ended (9 Nov 2026, F-D-08). Any later
 * message, such as the learner's next one, closes the marker on its own. */
export function endsStopped(messages: readonly LhMessage[]): boolean {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "custom" && m.customType === "plan-block") continue;
		return m.role === "assistant" && m.stopReason === "aborted";
	}
	return false;
}
