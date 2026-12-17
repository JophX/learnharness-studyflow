import type { ImageContent, Message, TextContent, Tool } from "@earendil-works/pi-ai";
import { splitSessionContext } from "../session-context-mark.ts";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

export type ClaudeContentBlock =
	| { type: "text"; text: string }
	| { type: "image"; source: { type: "base64"; media_type: string; data: string } };

export type ClaudeInput = {
	systemPrompt: string;
	tools: Tool[];
	userContent: ClaudeContentBlock[];
	/** The per-turn session context, split off the system prompt (undefined when there is none). */
	context: string | undefined;
	/** The messages the CLI sees, system messages excluded: the same indexing as conversationForReuse. */
	conversation: Message[];
};

type ReplayPart = string | ImageContent;

function toImageBlock(image: ImageContent): ClaudeContentBlock {
	return { type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } };
}

function getLabelledParts(label: string, content: string | (TextContent | ImageContent)[]): ReplayPart[] {
	if (typeof content === "string") return [`${label}\n${content}`];

	const text = content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
	const images = content.filter((block) => block.type === "image");

	return [text ? `${label}\n${text}` : label, ...images];
}

function getReplayParts(message: Message): ReplayPart[] {
	switch (message.role) {
		case "system":
			return [];

		case "user":
			return getLabelledParts("[user]", message.content);

		case "assistant":
			return message.content.flatMap((block) => {
				if (block.type === "text") return [`[assistant]\n${block.text}`];
				if (block.type === "toolCall") return [`[tool call ${block.name}] ${JSON.stringify(block.arguments)}`];
				return [];
			});

		case "toolResult": {
			const label = message.isError ? `[tool result ${message.toolName} error]` : `[tool result ${message.toolName}]`;
			return getLabelledParts(label, message.content);
		}
	}
}

function toContentBlocks(parts: ReplayPart[]): ClaudeContentBlock[] {
	const blocks: ClaudeContentBlock[] = [];
	let pendingText: string[] = [];

	const flushText = () => {
		if (pendingText.length > 0) blocks.push({ type: "text", text: pendingText.join("\n\n") });
		pendingText = [];
	};

	for (const part of parts) {
		if (typeof part === "string") {
			pendingText.push(part);
		} else {
			flushText();
			blocks.push(toImageBlock(part));
		}
	}

	flushText();

	return blocks;
}

function toUnlabelledBlocks(content: string | (TextContent | ImageContent)[]): ClaudeContentBlock[] {
	if (typeof content === "string") return [{ type: "text", text: content }];

	return content.map((block) => (block.type === "text" ? { type: "text", text: block.text } : toImageBlock(block)));
}

function toUserContent(conversation: Message[]): ClaudeContentBlock[] {
	const [first] = conversation;
	if (conversation.length === 1 && first?.role === "user") return toUnlabelledBlocks(first.content);

	return toContentBlocks(conversation.flatMap(getReplayParts));
}

export function toClaudeInput(messages: Message[]): ClaudeInput {
	const conversation = messages.filter((message) => message.role !== "system");

	// The per-turn session context rides after the conversation, so the system prompt (and the cache built on it) stays byte-identical turn to turn.
	const { stable, context } = splitSessionContext(getCurrentSystemPrompt(messages));
	const userContent = toUserContent(conversation);

	return {
		systemPrompt: stable,
		tools: getCurrentTools(messages),
		userContent: context ? [...userContent, { type: "text", text: `[session context: current for this turn, from the app]\n${context}` }] : userContent,
		context,
		conversation,
	};
}

/**
 * A resumed session already holds the history as real messages: send only the messages appended since, then the
 * session context when it changed. The context sits last, after the new messages, and says it replaces earlier ones,
 * so the pile of earlier blocks in the session never contradicts it.
 */
export function toResumedUserContent(conversation: Message[], from: number, context: string | undefined): ClaudeContentBlock[] {
	const fresh = conversation.slice(from);
	const held = fresh[0]?.role === "toolResult"
		? [{ type: "text" as const, text: "[Your last tool calls were held while this conversation paused, and the session closed them as interrupted. The app now delivers what they returned:]" }]
		: [];
	const content = [...held, ...toUserContent(fresh)];
	return context ? [...content, { type: "text", text: `[session context: updated for this turn, from the app; it replaces any earlier session context in this conversation]\n${context}` }] : content;
}

export function toStreamJsonLine(content: ClaudeContentBlock[]): string {
	return JSON.stringify({ type: "user", message: { role: "user", content } });
}
