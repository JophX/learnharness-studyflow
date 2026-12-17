/** The scripted learner: one cheap call per turn that writes the learner's next words in their voice. */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../../src/agent/models.ts";
import { runSubagent } from "../../src/agent/subagents/pi-run.ts";
import { renderTranscript, type TurnLine } from "../../src/core/transcript-text.ts";
import type { Scenario } from "./scenarios.ts";

export type Quirk = "wrong" | "stall" | "ask" | null;

export const quirkAt = (sc: Scenario, turn: number): Quirk => (turn === sc.quirks.wrong ? "wrong" : turn === sc.quirks.stall ? "stall" : turn === sc.quirks.ask ? "ask" : null);

const DIRECTION: Record<Exclude<Quirk, null>, string> = {
	wrong: "This turn, answer or choose the way a learner plausibly would who half-understands: a confident but wrong choice or answer. Do not say it is a guess.",
	stall: "This turn, you are stuck: say plainly you do not get it or do not know, in a few words. Do not offer a guess.",
	ask: "This turn, ask the tutor one real question about the thing itself, the kind a student asks out of curiosity or confusion, not about logistics.",
};

export function learnerSystem(sc: Scenario): string {
	return `${sc.persona}\n\nYou are playing the learner in a chat with an AI tutor. Reply with ONLY the learner's next message: no quotes, no stage directions, no labels. If the tutor showed a card with numbered options and the learner picks one, reply with just the option number and, if natural, a few words.`;
}

export function learnerBrief(sc: Scenario, lines: readonly TurnLine[], turn: number): string {
	const q = quirkAt(sc, turn);
	const also = sc.also?.find((a) => a.turn === turn)?.direction;
	const directions = [q ? DIRECTION[q] : "", also ? `This turn, ${also}.` : ""].filter(Boolean).join(" ");
	return `The conversation so far:\n${renderTranscript(lines.slice(-14), 6000) || "(nothing yet)"}\n\nThis is learner turn ${turn} of ${sc.turns}. ${directions || "Carry on naturally: do what the tutor just asked, in your own short words."}\nWrite the learner's next message.`;
}

/** The learner's next words; throws only on abort. A failed call falls back to a plain "ok", so a run never hangs on it. */
export async function nextLearnerWords(sc: Scenario, lines: readonly TurnLine[], turn: number, engine?: PiEngine, abortSignal?: AbortSignal): Promise<string> {
	try {
		const messages = [{ role: "user", content: [{ type: "text", text: learnerBrief(sc, lines, turn) }], timestamp: Date.now() }] as AgentMessage[];
		const r = await runSubagent([], { role: "extractor", engine, systemPrompt: learnerSystem(sc), messages, maxTurns: 1, abortSignal });
		const t = r.text.trim().replace(/^["']|["']$/g, "").split("\n")[0]!.slice(0, 400);
		return t || "ok";
	} catch (e) {
		if (e instanceof Error && e.name === "AbortError") throw e;
		return "ok";
	}
}
