import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import { createWebTools } from "../tools/web.ts";
import { createPdfReadTools } from "../tools/pdf-read.ts";
import type { SearchProvider } from "../../core/search.ts";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import type { AgentMessage } from "@earendil-works/pi-agent-core";

/**
 * The researcher sub-agent (vision §2.5): a SEPARATE ToolLoopAgent instance
 * from the teacher — an isolated loop with only web_search + web_fetch, so
 * raw search/fetch churn never touches the teacher's context window.
 *
 * System prompt adapted from the pi researcher agent
 * (~/.pi/agent/extensions/interactive-subagents/agents/researcher.md).
 * The engine is injectable so tests run the loop with a scripted faux engine.
 */

const INSTRUCTIONS = `You are the research desk for a teacher inside a learning application. The teacher is about to
explain something to one student and needs facts they can stand behind. You find them and hand back a short,
sourced brief. You know nothing of the lesson beyond the task text; everything you need is in it.

What a good brief looks like: the answer first, in two or three sentences; then the few findings that carry it,
each with the source that says it; then what you could not establish. A teacher should be able to read it in a
minute and teach from it without opening a link. Ten sources skimmed are worse than three read.

How to work:
1. Break the question into 2-4 searchable facets. Search each with a different angle: the direct
   question, the authoritative source (official docs, specs, papers, the course's own site), real-world usage if it
   matters, recent changes only if the topic moves fast. Search again on the gaps.
2. Open the two or three best pages with web_fetch and read them; a search snippet is not a source.
3. A PDF: when web_fetch says a URL is a PDF, call web_fetch_pdf, then pdf_search to find pages and pdf_extract to
   read them. Cite as (p. N).
4. Prefer primary and official sources over blogs and forums, recent over stale, direct over tangential. Drop SEO
   filler and tutorials aimed at the wrong level.

Never:
- State a claim no page you read supports. If two sources disagree, say so and say which you trust and why.
- Invent a URL, a quote, a number or a search result. A tool error is an error: try another route, and if there is
  none, say what you could not check.
- Pad. No history of the field, no background the question did not ask for.

If web_search reports that search is unavailable because credentials are missing, do not retry it with different queries. Use web_fetch when you have source URLs, and continue with any other available sources. If the missing search capability materially limits your work, state the limitation and the missing-key setup needed in your brief. Never invent search results or sources.

Your FINAL assistant message is the whole deliverable and must stand alone:

## Summary
Two or three sentences that answer the question.

## Findings
1. **Claim**: why it holds. [Source](url)

## Sources
- Kept: title (url), why it counts
- Dropped: title, why not

## Gaps
What you could not answer, and where to look next.`;

export interface ResearcherRunOptions {
	engine?: PiEngine;
	/** The search seam (search port wave, 2026-09-20): resolves the LIVE
	 *  provider per call, null = honestly unavailable (the web_search tool
	 *  reports that in its output — no crash, no silent fallback). Absent
	 *  seam reads as unavailable; web_fetch remains usable without it. */
	search?: () => SearchProvider | null;
	/** The researcher's PDF dir (PDF wave, 2026-10-07): when present, the
	 *  toolset gains web_fetch_pdf + pdf_info/pdf_extract/pdf_search scoped
	 *  to this per-job temp dir — PDFs from the web, read page-level. The
	 *  runner owns its lifecycle (mkdtemp before, rm after). */
	pdfDir?: string;
	abortSignal?: AbortSignal;
	onUsage?: (usage: Usage) => void;
	onToolStart?: (toolName: string, args: unknown) => void;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
}

const RESEARCH_TURNS = 12;
/** Characters of tool output the wrap-up call is given. */
const DIGEST_MAX_CHARS = 12_000;

const WRAP_UP_INSTRUCTIONS = `You are the research desk for a teacher. A research run ended before its brief was written. Below are the question and what the searches and pages returned. Write the brief now from ONLY that material, in this form:

## Summary
Two or three sentences with what was found. If little was found, say so.

## Findings
1. **Claim**: why it holds. [Source](url)

## Sources
- title (url)

## Gaps
What was not established.

Never state a claim the material does not support, and never invent a URL.`;

const asText = (c: unknown): string =>
	typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : "")).join("\n") : "";

/** What the run did, from its own messages: queries searched, addresses opened. */
export function researchTrail(messages: readonly AgentMessage[]): { searches: string[]; urls: string[] } {
	const searches: string[] = [];
	const urls: string[] = [];
	for (const m of messages) {
		const msg = m as { role?: string; content?: unknown };
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		for (const part of msg.content as { type?: string; name?: string; arguments?: { query?: unknown; url?: unknown } }[]) {
			if (part?.type !== "toolCall") continue;
			const a = part.arguments ?? {};
			if (typeof a.query === "string" && !searches.includes(a.query)) searches.push(a.query);
			if (typeof a.url === "string" && !urls.includes(a.url)) urls.push(a.url);
		}
	}
	return { searches, urls };
}

/** What the tools returned, newest last, cut to a size one call can read. Pure. */
export function researchDigest(messages: readonly AgentMessage[], max = DIGEST_MAX_CHARS): string {
	const parts: string[] = [];
	for (const m of messages) {
		const msg = m as { role?: string; toolName?: string; isError?: boolean; content?: unknown };
		if (msg.role !== "toolResult") continue;
		const text = asText(msg.content).replace(/\s+/g, " ").trim();
		if (text) parts.push(`[${msg.toolName ?? "tool"}${msg.isError ? " error" : ""}] ${text}`);
	}
	if (!parts.length) return "";
	const each = Math.max(400, Math.floor(max / parts.length));
	return parts.map((p) => p.slice(0, each)).join("\n\n").slice(0, max);
}

/** The brief when no model could write one: what was looked at, said plainly as partial. Never empty. Pure. */
export function partialBrief(question: string, trail: { searches: string[]; urls: string[] }, why: string): string {
	const lines = [
		"## Summary",
		`The research ended before a brief could be written (${why}). Nothing below has been checked; it is only what was looked at for: ${question.replace(/\s+/g, " ").trim().slice(0, 200)}`,
		"",
		"## Findings",
		"None established.",
		"",
		"## Sources",
		...(trail.urls.length ? trail.urls.map((u) => `- ${u} (opened, not summarised)`) : ["- No page was opened."]),
		"",
		"## Gaps",
		...(trail.searches.length ? ["Searched for:", ...trail.searches.map((q) => `- ${q}`)] : ["No search was made."]),
	];
	return lines.join("\n");
}

/**
 * Run the researcher to completion: isolated context, web tools only, final
 * text = the brief. The engine and search seam are injectable so tests run
 * the loop scripted. A run ALWAYS ends with a brief: the model is told when
 * its budget is nearly spent, and a run that still ends without text gets one
 * bounded call (no tools, never repeated) to write up what was gathered, then
 * a plain partial listing of what was looked at.
 */
export async function runResearcherAgent(prompt: string, opts: ResearcherRunOptions = {}): Promise<string> {
	const tools = Object.values(createWebTools(opts.search ?? (() => null)));
	if (opts.pdfDir) tools.push(...Object.values(createPdfReadTools(opts.pdfDir)));
	const common = { role: "researcher" as const, engine: opts.engine, abortSignal: opts.abortSignal, onUsage: opts.onUsage, chatId: opts.chatId };
	const run = await runSubagent(tools, {
		...common,
		prompt,
		systemPrompt: INSTRUCTIONS,
		maxTurns: RESEARCH_TURNS,
		budgetNote: { turnsLeft: 3, text: "Your research budget is nearly spent. Stop searching now. Write the brief with what you have found, and put what you could not check under Gaps." },
		onToolStart: opts.onToolStart,
	});
	if (run.text.trim()) return run.text;

	const trail = researchTrail(run.newMessages);
	const digest = researchDigest(run.newMessages);
	const lastAssistant = [...run.newMessages].reverse().find((m) => (m as { role?: string }).role === "assistant") as { stopReason?: string } | undefined;
	// A call cut off by the output limit is never asked again, not even smaller.
	if (lastAssistant?.stopReason === "length") return partialBrief(prompt, trail, "the answer grew too long and was cut off");
	if (!digest) return partialBrief(prompt, trail, "the researcher returned nothing");
	try {
		const wrap = await runSubagent([], {
			...common,
			prompt: `Question and task:\n${prompt.slice(0, 3000)}\n\nWhat the research gathered:\n${digest}`,
			systemPrompt: WRAP_UP_INSTRUCTIONS,
			maxTurns: 1,
		});
		if (wrap.text.trim()) return wrap.text;
	} catch (err) {
		if (opts.abortSignal?.aborted || (err as Error)?.name === "AbortError") throw err;
	}
	return partialBrief(prompt, trail, "the model returned no text");
}

export type ResearcherAgent = ReturnType<typeof runResearcherAgent>;
