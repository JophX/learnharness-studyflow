/**
 * What the learner SAW and DID in a chat, as plain text for a judge or a reviewer: the tutor's words, the cards it showed,
 * the labs it opened, the learner's typed words and their answers. A send_to_user the app held back (an error result)
 * never reached them, so it is left out; tool plumbing is left out. Pure; reads the persisted message shapes loosely.
 */
export interface TurnLine { who: "learner" | "tutor" | "card" | "lab" | "answer"; text: string }

const CARD_TOOLS = new Set(["quiz", "ask", "explain", "probe", "recall", "problem"]);
const flat = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text?: unknown }).text ?? "") : "")).join(" ") : "");
const oneLine = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);

function cardText(args: Record<string, unknown>): string {
	const q = String(args.question ?? args.prompt ?? args.text ?? "").trim();
	const opts = Array.isArray(args.options) ? args.options.map((o, i) => `${i + 1}) ${typeof o === "string" ? o : String((o as { label?: unknown }).label ?? "")}`).join("  ") : "";
	return oneLine(`${q}${opts ? `  [${opts}]` : ""}`, 600);
}

function answerText(details: unknown): string {
	const d = (details ?? {}) as { dontKnow?: boolean; text?: string; other?: string; answers?: { label?: string }[]; correct?: boolean };
	if (d.dontKnow) return "I don't know";
	const bits = [...(d.answers ?? []).map((a) => a.label ?? ""), d.text ?? "", d.other ?? ""].filter(Boolean).join("; ");
	return `${bits}${d.correct === true ? "  (right)" : d.correct === false ? "  (wrong)" : ""}`.trim();
}

export function visibleLines(messages: readonly unknown[]): TurnLine[] {
	const ms = messages as { role?: string; content?: unknown; toolName?: string; toolCallId?: string; isError?: boolean; details?: unknown }[];
	const held = new Set(ms.filter((m) => m.role === "toolResult" && m.isError).map((m) => m.toolCallId));
	const out: TurnLine[] = [];
	// What the learner SAW follows the view's two rules (core/view.ts): a turn never shows the same words twice (plain text, then again
	// through send_to_user), and the model's closing remark after send_to_user is hidden reasoning. The judge reads this, so it must not see more.
	let delivered = false;
	let shown = new Set<string>();
	const seen = (text: string) => { const k = text.replace(/\s+/g, " ").trim(); if (!k) return true; if (shown.has(k)) return true; shown.add(k); return false; };
	for (const m of ms) {
		if (m.role === "user" || (m.role === "toolResult" && m.toolName && CARD_TOOLS.has(m.toolName) && !m.isError)) { delivered = false; shown = new Set(); }
		if (m.role === "user") {
			const t = oneLine(flat(m.content), 1500);
			if (t) out.push({ who: "learner", text: t });
		} else if (m.role === "assistant" && Array.isArray(m.content)) {
			const parts = m.content as { type?: string; text?: string; id?: string; name?: string; arguments?: Record<string, unknown> }[];
			const closing = delivered && !parts.some((p) => p.type === "toolCall");
			if (parts.some((p) => p.type === "toolCall" && p.name === "send_to_user" && !held.has(p.id))) delivered = true;
			for (const p of parts) {
				if (p.type === "text" && p.text?.trim()) { if (!closing && !(m as { heldPlain?: boolean }).heldPlain && !seen(p.text)) out.push({ who: "tutor", text: oneLine(p.text, 2500) }); }
				else if (p.type === "toolCall" && p.name === "send_to_user" && !held.has(p.id)) {
					const msg = String(p.arguments?.message ?? "").trim();
					if (msg && !seen(msg)) out.push({ who: "tutor", text: oneLine(msg, 2500) });
				} else if (p.type === "toolCall" && p.name === "lab_open") out.push({ who: "lab", text: `opened lab ${String(p.arguments?.labId ?? "?")}` });
				else if (p.type === "toolCall" && p.name && CARD_TOOLS.has(p.name) && p.arguments) out.push({ who: "card", text: `${p.name}: ${cardText(p.arguments)}` });
			}
		} else if (m.role === "toolResult" && m.toolName && CARD_TOOLS.has(m.toolName) && m.details) {
			const t = answerText(m.details);
			if (t) out.push({ who: "answer", text: oneLine(t, 600) });
		}
	}
	return out;
}

const LABEL: Record<TurnLine["who"], string> = { learner: "LEARNER", tutor: "TUTOR", card: "CARD SHOWN", lab: "LAB", answer: "LEARNER ANSWERED" };

/** The transcript as one text; over `maxChars` the middle is cut and the cut is said, so the opening and the latest stay. */
export function renderTranscript(lines: readonly TurnLine[], maxChars = 30_000): string {
	const all = lines.map((l, i) => `[${i + 1}] ${LABEL[l.who]}: ${l.text}`);
	const text = all.join("\n");
	if (text.length <= maxChars) return text;
	const head = text.slice(0, Math.floor(maxChars * 0.35));
	const tail = text.slice(text.length - Math.floor(maxChars * 0.65));
	return `${head}\n[... middle of the transcript cut for length ...]\n${tail}`;
}
