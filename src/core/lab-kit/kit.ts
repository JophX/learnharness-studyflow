/**
 * The lab kit's TypeScript side (docs/LESSON_ARCHITECTURE.md 5.1 and 5.4), pure. The kit (kit.js) is infrastructure: events back,
 * theming, truth probes, optional helpers. It does not decide what a lab looks like. A lab is the kit plus whatever page its
 * builder invents for the mechanism; this file wraps that page so it runs in the sandboxed frame.
 */
export const KIT_VERSION = 2;
export const KIT_MAX_BYTES = 15 * 1024;

/** A lab can load and send nothing. */
export const LAB_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

/** The complete document: head with the CSP, the kit inline, then the builder's fragment (markup, <style> and <script> calling Lab.init). */
export function labDocument(title: string, fragment: string, kitJs: string): string {
	const safeTitle = title.replace(/[<>&]/g, " ").replace(/\s+/g, " ").trim() || "Lab";
	return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${LAB_CSP}"><title>${safeTitle}</title></head><body><script>${kitJs.replace(/<\/script/gi, "<\\/script")}</script>\n${fragment}\n</body></html>`;
}

/** Whether a stored document carries the sandbox policy (the frame refuses one that does not). */
export const hasLabCsp = (html: string): boolean => html.includes(`http-equiv="Content-Security-Policy"`) && html.includes("default-src 'none'");

/** The frame's whole srcdoc: the document, with the policy put first when a hand-written one lacks it. */
export function labSrcDoc(html: string): string {
	return hasLabCsp(html) ? html : `<meta http-equiv="Content-Security-Policy" content="${LAB_CSP}">${html}`;
}

export const LAB_EVENT_KINDS = ["ready", "step", "back", "reset", "play", "toggle", "slider", "chip", "gate", "done", "say", "action"] as const;

export interface LabEvent { type: "lab-event"; v: 1; lab: string; t: number; kind: (typeof LAB_EVENT_KINDS)[number]; [k: string]: unknown }
/** What the chat shows for one lab (the tool's details); the page itself is served from the library. */
export interface LabOpenDetails { labId: string; version: number; title: string; scenario?: string }

/** The parent's door: a message is a lab event only when it is small, of a known kind, and from this lab's id. Pure. */
export function parseLabEvent(data: unknown, labId: string): LabEvent | null {
	if (!data || typeof data !== "object") return null;
	const d = data as Record<string, unknown>;
	if (d.type !== "lab-event" || d.v !== 1 || d.lab !== labId || typeof d.t !== "number") return null;
	if (!(LAB_EVENT_KINDS as readonly string[]).includes(String(d.kind))) return null;
	try { if (JSON.stringify(data).length > 2048) return null; } catch { return null; }
	return d as LabEvent;
}

/** At most `perSecond` messages a second; returns a function that says whether this one is let through. */
export function labRateLimit(perSecond = 20, now: () => number = Date.now): () => boolean {
	let windowStart = 0, n = 0;
	return () => { const t = now(); if (t - windowStart >= 1000) { windowStart = t; n = 0; } return ++n <= perSecond; };
}
