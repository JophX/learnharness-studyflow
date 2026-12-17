/**
 * The research pass of a topic of the learner's own (12 Nov core audit, finding 1: a course about reading AI papers "cannot
 * name one real paper", because its planner had only read and grep). The planner gets web_search and web_fetch (the
 * researcher's own tools, src/agent/tools/web.ts) while it plans, and every address a search returned or a fetch read is
 * kept: added to what the plan may cite (V9: "never invent one") and written to research.md, so the later steps of the
 * lesson, written one at a time, and the course's module writers read the same sources.
 */
import * as fs from "node:fs";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { createWebTools } from "../../agent/tools/web.ts";
import type { SearchProvider } from "../../core/search.ts";

/** What the planner reads of one fetched page: enough to name its sections and quote it, not a whole paper in context. */
export const FETCH_CHARS = 14_000;
const URL_RE = /https?:\/\/[^\s)<>"'`\]]+/g;

export interface ResearchLog {
	/** Every address seen: search results and pages read. A plan may cite these. */
	urls: string[];
	/** What was looked up and read, newest last, as research.md holds it. */
	notes: string[];
	/** research.md, appended as the run goes; absent: kept in memory only. */
	file?: string;
}

export const newResearchLog = (file?: string): ResearchLog => ({ urls: [], notes: [], ...(file ? { file } : {}) });

const textOf = (r: unknown): string => {
	const c = (r as { content?: unknown })?.content;
	return Array.isArray(c) ? c.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : "")).join("\n") : "";
};

function note(log: ResearchLog, text: string): void {
	log.notes.push(text);
	if (log.file) { try { fs.appendFileSync(log.file, `${text}\n\n`); } catch { /* the log is a convenience; the urls are kept in memory */ } }
}

const addUrl = (log: ResearchLog, url: string) => { const u = url.replace(/[.,;:]+$/, ""); if (!log.urls.includes(u)) log.urls.push(u); };

/** The research text as a section of a prompt or an evidence file; empty when nothing was looked up. */
export function researchNotes(log: ResearchLog, max = 6000): string {
	if (!log.notes.length) return "";
	const all = log.notes.join("\n\n");
	return ["# What the research found (search results and pages read; cite only these addresses)", all.length <= max ? all : `${all.slice(0, max - 1)}…`].join("\n");
}

/**
 * How a planner's prompt names its research tools (opening policy item 11: on 12 Nov web_search had no engine and 3 of 3 calls
 * failed). With no search engine set up, only web_fetch is offered and the prompt says so.
 */
export function researchToolsLine(search: () => SearchProvider | null): string {
	let ready = false;
	try { ready = search() !== null; } catch { /* no engine */ }
	return ready ? "web_search and web_fetch" : "web_fetch (no search engine is set up: fetch the addresses the evidence and their files give)";
}

/**
 * web_search and web_fetch for a planner, recording into `log`. A fetched page is cut to FETCH_CHARS (the researcher sub-agent
 * keeps whole pages; a planner keeps its context for the plan). Never throws: the tools' own errors come back as text.
 * With no search engine set up, web_search is left out rather than offered to fail on every call.
 */
export function researchTools(log: ResearchLog, search: () => SearchProvider | null): Record<string, AgentTool<any>> {
	let searchReady = false;
	try { searchReady = search() !== null; } catch { /* no engine */ }
	const base = createWebTools(search);
	const wrap = (t: AgentTool<any>, after: (input: Record<string, unknown>, text: string) => string | undefined): AgentTool<any> => ({
		...t,
		description: `${t.description} Everything it returns may be cited in the plan by its exact address.`,
		execute: async (id, input, signal, onUpdate) => {
			const r = await t.execute(id, input, signal, onUpdate);
			try {
				const text = textOf(r);
				const cut = after((input ?? {}) as Record<string, unknown>, text);
				if (cut !== undefined) return { ...r, content: [{ type: "text", text: cut }] } as typeof r;
			} catch { /* the result stands as the tool gave it */ }
			return r;
		},
	});
	return {
		...(searchReady ? { web_search: wrap(base.web_search!, (input, text) => {
			const found = text.match(URL_RE) ?? [];
			for (const u of found) addUrl(log, u);
			let hits: { title?: string; url?: string; snippet?: string }[] = [];
			try { const v = JSON.parse(text) as unknown; if (Array.isArray(v)) hits = v as typeof hits; } catch { /* a message, not results */ }
			note(log, [`## Searched: ${String(input.query ?? "")}`, ...(hits.length ? hits.map((h) => `- ${h.title ?? "(no title)"}: ${h.url ?? ""}${h.snippet ? ` | ${h.snippet.replace(/\s+/g, " ").slice(0, 200)}` : ""}`) : [`- ${text.replace(/\s+/g, " ").slice(0, 200)}`])].join("\n"));
			return undefined;
		}) } : {}),
		web_fetch: wrap(base.web_fetch!, (input, text) => {
			const url = String(input.url ?? "");
			const failed = /^web_fetch failed/.test(text.trim());
			if (!failed && url) addUrl(log, url);
			note(log, failed ? `## Could not read: ${url}` : `## Read: ${url}\n${text.replace(/\s+/g, " ").slice(0, 400)}`);
			return text.length > FETCH_CHARS ? `${text.slice(0, FETCH_CHARS)}\n\n[Cut at ${FETCH_CHARS} characters for planning; fetch a narrower page, or read it again later in the lesson.]` : undefined;
		}),
	};
}
