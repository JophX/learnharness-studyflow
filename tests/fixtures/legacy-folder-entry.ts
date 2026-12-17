/**
 * The folder-entry pair an OLD record carries: the synthetic probe_done ("Started inside a folder: no probe.") every chat started
 * inside a folder, on a purpose or from start_studying was born with until 12 Nov 2026. No code writes one now
 * (docs/design/opening-policy.md, item 3; tests/opening-policy.test.ts guards it). Tests build old records with this.
 */
import { FOLDER_ENTRY_SUMMARY } from "../../src/core/contracts/chat.ts";
import type { LhMessage } from "../../src/core/native-messages.ts";

export function legacyFolderEntryMessages(folderTitle: string, resultText = "This session started inside a folder."): LhMessage[] {
	const callId = `folder_entry_${Math.random().toString(36).slice(2, 10)}`;
	const now = Date.now();
	return [
		{
			id: `msg_${callId}_a`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "probe_done", arguments: { assessment: { strands: [{ strand: folderTitle, assessment: "See what mind_read returns." }], summary: FOLDER_ENTRY_SUMMARY } } }],
			timestamp: now,
			api: "faux",
			provider: "synthetic",
			model: "synthetic-folder-entry",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
		},
		{ id: `msg_${callId}_r`, role: "toolResult", toolCallId: callId, toolName: "probe_done", content: [{ type: "text", text: resultText }], details: { ok: true }, isError: false, timestamp: now },
	] as LhMessage[];
}
