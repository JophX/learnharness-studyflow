import type { Api, Message, Model, TranscriptContext } from "@earendil-works/pi-ai";
import { splitSessionContext } from "../session-context-mark.ts";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

/** Compare model-visible history, not app IDs, timestamps, usage, or Pi's added thinkingLevel. */
export function conversationForReuse(messages: Message[]): unknown[] {
	return messages.flatMap((message): unknown[] => {
		switch (message.role) {
			case "system": return [];
			case "user": return [{ role: message.role, content: message.content }];
			case "assistant": return [{ role: message.role, content: message.content }];
			case "toolResult": return [{
				role: message.role,
				toolCallId: message.toolCallId,
				toolName: message.toolName,
				content: message.content,
				isError: message.isError,
			}];
		}
	});
}

export function configurationForReuse(model: Model<Api>, context: TranscriptContext, effort: string): unknown {
	// Only the stable prefix: the session context behind the mark (clock, State block with its per-turn counters) changes every
	// turn by design, and a waiting CLI process must still take the learner's answer (the new State block rode in 11 Nov and
	// made every answer spawn a second process).
	const systemPrompt = splitSessionContext(getCurrentSystemPrompt(context.messages) ?? "").stable;
	const tools = getCurrentTools(context.messages);
	// The wire is JSON: TypeBox's schema symbols are not CLI configuration.
	return JSON.parse(JSON.stringify({ model, effort, systemPrompt, tools })) as unknown;
}
