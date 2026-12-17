"use client";

import { useContext, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { ChatActionsContext } from "@/components/chat";
import type { ArtifactPartProps } from "@/src/core";
import { taskAnswerText, type TaskCardDetails } from "@/src/core/task-card.ts";

/**
 * The card for something done outside the app (docs/LESSON_ARCHITECTURE.md 5.7): the exact command, path or address with a
 * copy button, what to look for, an optional guess to make first, and a box where they paste what they got. The paste goes to
 * the tutor as their next message, and the tutor judges it.
 */
export function isTaskDetails(v: unknown): v is TaskCardDetails {
	const d = v as Partial<TaskCardDetails> | null | undefined;
	return !!d && d.ok === true && typeof d.title === "string" && typeof d.lookFor === "string" && (d.kind === "run" || d.kind === "look" || d.kind === "web");
}

function Copyable({ label, text }: { label: string; text: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<div className="mt-3">
			<div className="mb-1 text-xs text-muted-foreground">{label}</div>
			<div className="flex items-start gap-2 rounded-lg bg-muted/60 px-3 py-2">
				<pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-all font-mono text-sm" data-testid="task-text">{text}</pre>
				<button type="button" aria-label={`Copy ${label.toLowerCase()}`} className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-foreground"
					onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); }}>
					{copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
				</button>
			</div>
		</div>
	);
}

export function TaskCard({ part }: ArtifactPartProps) {
	const actions = useContext(ChatActionsContext);
	const [got, setGot] = useState("");
	const [sent, setSent] = useState(false);
	if (part.state !== "output-available" || !isTaskDetails(part.output)) return null;
	const d = part.output;
	return (
		<div className="my-3 rounded-xl border bg-card p-4 text-card-foreground" data-testid="task-card">
			<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{d.kind === "run" ? "on your machine" : d.kind === "look" ? "open it" : "open the page"}</div>
			<div className="mt-1 text-base font-medium">{d.title}</div>
			{d.kind === "run" && d.path && <Copyable label="In this folder" text={d.path} />}
			{d.kind === "run" && d.command && <Copyable label="Run" text={d.command} />}
			{d.kind === "look" && d.path && <Copyable label="Open" text={d.path} />}
			{d.kind === "web" && d.url && <Copyable label="Open" text={d.url} />}
			{d.predictFirst && <p className="mt-3 text-sm"><span className="text-muted-foreground">Guess first: </span>{d.predictFirst}</p>}
			<p className="mt-3 text-sm"><span className="text-muted-foreground">Look for: </span>{d.lookFor}</p>
			{sent ? (
				<p className="mt-3 text-sm text-muted-foreground" data-testid="task-sent">Sent.</p>
			) : (
				<div className="mt-3">
					<textarea value={got} onChange={(e) => setGot(e.target.value)} rows={4} placeholder={d.kind === "run" ? "Paste what you got (output or error)" : "What you saw"}
						className="w-full resize-y rounded-lg border bg-background px-3 py-2 font-mono text-sm" data-testid="task-answer" />
					<button type="button" disabled={!got.trim() || !actions?.sendText} className="mt-2 rounded-lg bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-40"
						onClick={() => { actions?.sendText(taskAnswerText(d, got)); setSent(true); }}>Send</button>
				</div>
			)}
		</div>
	);
}
