/** Records the per-chat token meter on the turn entry and, when a bound (core/token-guard.ts) is passed, writes a clear
 *  warning to the server log and one line to data/token-alerts.log. It never sounds by itself: every alarm goes through the
 *  operator, who reads that file and decides what reaches the user. */
import { appendFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { TurnUsage } from "../core/contracts/chat.ts";
import { cumulativeBefore, meterTurn } from "../core/token-guard.ts";

export function recordTokenAlert(line: string): void {
	if (process.env.NODE_ENV === "test") return;
	try { appendFileSync(path.join(PATHS.data, "token-alerts.log"), `${new Date().toISOString()} ${line}
`); } catch { /* an alert never breaks a turn */ }
}

/** Adds tokens + cumulativeTokens to the entry about to be logged; warns when a bound is passed. `before` = the chat's turns so far. */
export function meterEntry(chatId: string, before: readonly TurnUsage[] | undefined, entry: TurnUsage, alert: (line: string) => void = recordTokenAlert): TurnUsage {
	const reading = meterTurn(cumulativeBefore(before), entry.steps);
	for (const w of reading.warnings) console.warn(`[token-meter] WARNING chat ${chatId}: ${w}. Look at it with: node node_modules/tsx/dist/cli.mjs scripts/token-audit.mts ${chatId}`);
	if (reading.warnings.length > 0) alert(`chat ${chatId}: ${reading.warnings.join("; ")}`);
	return { ...entry, tokens: reading.turnTokens, cumulativeTokens: reading.cumulativeTokens };
}
