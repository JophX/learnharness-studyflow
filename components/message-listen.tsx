"use client";

import { useCallback, useState } from "react";
import { ReadAloudButton } from "@/components/read-aloud";
import { cn } from "@/lib/utils";

/** Everything an assistant message says (its text parts joined). Listen under a message reads only its newest block: see lastTextBlock in lib/auto-read.ts. */
export function listenText(parts: readonly { type: string; text?: string }[]): string {
	return parts
		.filter((p) => p.type === "text" && typeof p.text === "string")
		.map((p) => p.text as string)
		.join("\n")
		.trim();
}

/**
 * The quiet speaker under a teacher/assistant message: hidden until the message is hovered or focused (the parent
 * carries `group`), and kept visible while it reads. The same ReadAloudButton as the doc reader: same engines, same
 * voice menu. Each message owns its player, so a new reply never interrupts one that is playing.
 */
export function MessageListen({ role = "assistant", text, className }: { role?: string; text: string; className?: string }) {
	const [playing, setPlaying] = useState(false);
	const onCurrentId = useCallback((id: string | null) => setPlaying(id !== null), []);
	if (role !== "assistant" || !text.trim()) return null;
	return (
		<div
			data-testid="message-listen"
			className={cn(
				"opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
				playing && "opacity-100",
				className,
			)}
		>
			<ReadAloudButton chunks={[{ id: "message", text }]} label="Listen" onCurrentId={onCurrentId} />
		</div>
	);
}
