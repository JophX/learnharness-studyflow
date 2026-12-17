"use client";

import { useContext, useState } from "react";
import { PlayIcon, SendIcon } from "lucide-react";
import { ChatActionsContext } from "@/components/chat";
import { Button } from "@/components/ui/button";
import type { ArtifactPartProps } from "@/src/core";

interface LabRun {
	ok: boolean;
	output: string;
	images: { name: string; dataUrl: string }[];
}

/** A Python lab in the lesson: read it, press Run, see what happens, send the result to the teacher. */
export function LabCard({ part }: ArtifactPartProps) {
	const actions = useContext(ChatActionsContext);
	const input = part.input as { name?: string; code?: string } | undefined;
	const verified = JSON.stringify(part.output ?? "").includes("VERIFIED");
	const [run, setRun] = useState<LabRun | null>(null);
	const [running, setRunning] = useState(false);
	const [sent, setSent] = useState(false);
	if (!verified || !input?.name || !input.code) return null;

	const start = async () => {
		setRunning(true);
		setSent(false);
		try {
			const res = await fetch("/api/labs/run", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ chatId: actions?.chatId, name: input.name }),
			});
			setRun(res.ok ? ((await res.json()) as LabRun) : { ok: false, output: "This lab could not be started.", images: [] });
		} catch {
			setRun({ ok: false, output: "This lab could not be started.", images: [] });
		} finally {
			setRunning(false);
		}
	};

	return (
		<div data-testid="lab-card" className="my-3 overflow-hidden rounded-xl border bg-card/60">
			<div className="flex items-center justify-between gap-2 border-b px-3 py-2">
				<span className="truncate text-xs uppercase tracking-wider text-muted-foreground">Lab: {input.name}.py</span>
				<Button size="sm" disabled={running} onClick={() => void start()} data-testid="lab-run">
					<PlayIcon className="size-3.5" />
					{running ? "Running…" : run ? "Run again" : "Run"}
				</Button>
			</div>
			<details>
				<summary className="cursor-pointer px-3 py-2 text-xs text-muted-foreground">Read the code</summary>
				<pre className="max-h-96 overflow-auto px-3 pb-3 text-xs leading-relaxed"><code>{input.code}</code></pre>
			</details>
			{run && (
				<div className="border-t px-3 py-2">
					{!run.ok && <p className="mb-1 text-xs text-destructive">It stopped with an error.</p>}
					<pre data-testid="lab-output" className="max-h-96 overflow-auto whitespace-pre-wrap text-xs leading-relaxed">{run.output || "It finished without printing anything."}</pre>
					{run.images.map((image) => (
						// eslint-disable-next-line @next/next/no-img-element -- a local data URL, not a remote image
						<img key={image.name} src={image.dataUrl} alt={`Figure ${image.name} from the lab`} className="mt-2 max-w-full rounded-md bg-white" />
					))}
					<Button
						variant="outline"
						size="sm"
						className="mt-2"
						disabled={sent || !actions}
						data-testid="lab-send"
						onClick={() => {
							setSent(true);
							actions?.sendText(`I ran ${input.name}.py. It printed:\n\n${run.output.slice(0, 4000)}${run.output.length > 4000 ? `\n\n[The output is ${run.output.length} characters; only the first 4000 were sent. Ask me for a specific part if you need more.]` : ""}`);
						}}
					>
						<SendIcon className="size-3.5" />
						{sent ? "Sent" : "Send this to the teacher"}
					</Button>
				</div>
			)}
		</div>
	);
}
