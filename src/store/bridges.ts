/**
 * E11: apply a graded bridge outcome to the old concept's memory and log it.
 *   review/bridge-outcomes.jsonl   one line per outcome (also mentions), so a later direct card result can test
 *                                  whether a bridge success predicted it
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { bridgeEffect, type BridgeOutcome } from "../core/bridge-outcome.ts";
import { conceptName } from "./concepts.ts";
import { conceptUnit, linkUnit } from "./learner.ts";
import { observe } from "./observe.ts";
import { bridgeScorerSetting } from "./pack-input.ts";
import { reviewOf } from "./review.ts";

const LOG = () => path.join(PATHS.data, "review", "bridge-outcomes.jsonl");

export interface BridgeLogLine { at: string; concept: string; via: string; outcome: BridgeOutcome; applied: "none" | "credit" | "lapse"; scorer: "ppr" | "distance"; chatId?: string; evidence?: string }

export async function recordBridgeOutcome(o: { concept: string; via?: string | string[]; outcome: BridgeOutcome; chatId?: string; evidence?: string; now?: Date }): Promise<BridgeLogLine> {
	const now = o.now ?? new Date();
	const concept = conceptName(o.concept);
	const via = [o.via ?? []].flat().map(conceptName).join(", ");
	const effect = bridgeEffect(o.outcome);
	let applied = effect.action;
	// Credit goes to an existing card only; with none there is nothing to harden yet (the answer is still evidence).
	if (effect.action === "credit" && !reviewOf(concept, now)) applied = "none";
	if (effect.action !== "none") {
		// U02a: the same answer is evidence on the old unit and on the bond to today's idea. A failure is a wrong row with a gap on the old unit.
		const failed = effect.action === "lapse";
		const old = conceptUnit(concept);
		const links = [o.via ?? []].flat().map(conceptName).filter((v) => v && v !== concept);
		observe({
			at: now.toISOString(), source: "bridge", item: `bridge:${o.chatId ?? "?"}:${concept}:${links.join("+")}:${now.toISOString()}`, correct: !failed, hinted: o.outcome === "hinted",
			...(o.chatId ? { ref: o.chatId } : {}),
			...(failed ? { issue: { kind: "gap" as const, text: o.evidence?.trim() || `could not use ${concept} when it came up in ${via || "another course"}` } } : {}),
			targets: [{ folder: old.folder, unit: old.skill, role: "primary", weight: failed ? 1 : effect.weight! }, ...links.map((v) => { const l = linkUnit(concept, v); return { folder: l.folder, unit: l.skill, role: "link" as const, weight: 1 }; })],
		});
	}
	const line: BridgeLogLine = { at: now.toISOString(), concept, via, outcome: o.outcome, applied, scorer: bridgeScorerSetting(), ...(o.chatId ? { chatId: o.chatId } : {}), ...(o.evidence ? { evidence: o.evidence } : {}) };
	fs.mkdirSync(path.dirname(LOG()), { recursive: true });
	fs.appendFileSync(LOG(), JSON.stringify(line) + "\n");
	return line;
}

export function bridgeLog(): BridgeLogLine[] {
	if (!fs.existsSync(LOG())) return [];
	return fs.readFileSync(LOG(), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as BridgeLogLine]; } catch { return []; } });
}
