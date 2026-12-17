"use client";

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { ChatActionsContext } from "@/components/chat";
import { createLabEventBatcher, gateAnswerText } from "@/src/core/lab-event-batcher";
import { buildDemoSrcDoc, INITIAL_DEMO_BRIDGE_STATE, reduceDemoBridgeState, type DemoBridgeState } from "@/components/artifacts/demo-card";
import { labRateLimit, labSrcDoc, parseLabEvent, type LabEvent, type LabOpenDetails } from "@/src/core/lab-kit/kit.ts"; // explicit: kit.js (the iframe script) sits beside kit.ts and webpack resolves .js first
import type { ArtifactPartProps } from "@/src/core";

/**
 * The lab frame (docs/LESSON_ARCHITECTURE.md 5.4): a stored lab in a sandboxed iframe (allow-scripts only, no
 * allow-same-origin) under a policy that lets it load and send nothing. The chat holds { labId, version, scenario }; the page
 * is fetched from the library. The parent accepts only small, known lab events from this iframe's window, at most 20 a second,
 * and sends the lab nothing but `lab-config` (scenario, theme).
 */

export function isLabOpenDetails(v: unknown): v is LabOpenDetails {
	const d = v as Partial<LabOpenDetails> | null | undefined;
	return typeof d?.labId === "string" && typeof d.version === "number" && typeof d.title === "string";
}

export function LabCard({ part }: ArtifactPartProps) {
	const actions = useContext(ChatActionsContext);
	const chatId = actions?.chatId;
	const send = useRef(actions?.sendText);
	send.current = actions?.sendText;
	const batcher = useMemo(() => (chatId ? createLabEventBatcher({
		// best-effort: the lab log is for the next turn's context; a lost batch only means the teacher sees fewer clicks
		post: (events) => fetch(`/api/chats/${encodeURIComponent(chatId)}/lab-events`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ events }) }),
		onGate: (e) => send.current?.(gateAnswerText(e)),
	}) : null), [chatId]);
	useEffect(() => () => batcher?.dispose(), [batcher]);
	if (part.state !== "output-available") return null;
	return isLabOpenDetails(part.output) ? <LabFrame details={part.output} {...(batcher ? { onEvent: batcher.push } : {})} /> : null;
}

export function LabFrame({ details, onEvent }: { details: LabOpenDetails; onEvent?: (e: LabEvent) => void }) {
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const allow = useMemo(() => labRateLimit(20), []);
	const [html, setHtml] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const [bridge, setBridge] = useState<DemoBridgeState>(INITIAL_DEMO_BRIDGE_STATE);

	useEffect(() => {
		let live = true;
		fetch(`/api/labs/library/${encodeURIComponent(details.labId)}?v=${details.version}`)
			.then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
			.then((t) => live && setHtml(t))
			.catch(() => live && setFailed(true));
		return () => { live = false; };
	}, [details.labId, details.version]);

	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
			if (!allow()) return;
			setBridge((prev) => reduceDemoBridgeState(prev, event.data));
			const e = parseLabEvent(event.data, details.labId);
			if (e) onEvent?.(e);
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [allow, details.labId, onEvent]);

	const srcDoc = useMemo(() => (html === null ? "" : buildDemoSrcDoc(labSrcDoc(html))), [html]);
	const sendConfig = () => {
		const win = iframeRef.current?.contentWindow;
		if (!win) return;
		const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
		win.postMessage({ type: "lab-config", theme, ...(details.scenario ? { scenario: details.scenario } : {}) }, "*");
	};

	return (
		<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="lab-card">
			<div className="flex min-w-0 items-baseline gap-2">
				<span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">lab</span>
				<span className="truncate text-xs font-medium tracking-wide text-foreground">{details.title}</span>
			</div>
			{failed && <p className="mt-2 text-sm text-muted-foreground" data-testid="lab-failed">This lab could not be loaded.</p>}
			{bridge.error && <p className="mt-2 text-sm text-red-500">This lab threw an error: {bridge.error}</p>}
			{html !== null && (
				<iframe
					ref={iframeRef}
					title={details.title}
					sandbox="allow-scripts"
					srcDoc={srcDoc}
					scrolling="no"
					onLoad={sendConfig}
					className="mt-2 w-full rounded-lg border"
					style={{ height: bridge.height ?? 420, boxSizing: "content-box" }}
					data-testid="lab-iframe"
				/>
			)}
		</div>
	);
}
