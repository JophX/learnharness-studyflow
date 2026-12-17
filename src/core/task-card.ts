/** The task card's data and the message its pasted answer becomes (pure: the card and the tool both use it). */
/** What the card shows (docs/LESSON_ARCHITECTURE.md 5.7): the exact thing to do outside the app and what to look for. */
export interface TaskCardDetails {
	ok: boolean;
	kind: "run" | "look" | "web";
	title: string;
	/** run: the exact command, one line or several. */
	command?: string;
	/** run: the folder to run it in. look: the file or folder to open. */
	path?: string;
	/** web: the address to open. */
	url?: string;
	lookFor: string;
	predictFirst?: string;
	error?: string;
}

/** The message a pasted answer becomes (the card sends it as the learner's next turn). */
export function taskAnswerText(d: Pick<TaskCardDetails, "kind" | "title" | "command">, got: string): string {
	const text = got.trim().slice(0, 6000);
	const what = d.kind === "run" ? `I ran ${d.command ? `\`${d.command.split("\n")[0]}\`` : "it"}` : d.kind === "look" ? "I looked" : "I opened the page";
	return `${what} (${d.title}). What I got:\n\`\`\`\n${text}\n\`\`\``;
}
