/**
 * Plays one scenario against the SANDBOX over HTTP (never :3000/:3001): opens a chat, sends the learner's words, waits for the
 * turn to settle (the start_studying steer wakes a follow-up turn, so the message count must hold still), answers a pending
 * card when there is one, and returns the visible lines. Read-only on everything but the sandbox's own chat.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { danglingQuestionOf } from "../../src/core/native-messages.ts";
import { toolQuestionKind } from "../../src/core/pending.ts";
import { visibleLines, type TurnLine } from "../../src/core/transcript-text.ts";
import type { PiEngine } from "../../src/agent/models.ts";
import { nextLearnerWords } from "./learner.ts";
import type { Scenario } from "./scenarios.ts";

export interface SandboxState { url: string; dataDir: string; port: number }
export interface PlayResult { chatId: string; lines: TurnLine[]; turns: number; errors: string[]; ended: string }
export interface PlayOptions { state: SandboxState; engine?: PiEngine; turns?: number; settleMs?: number; turnTimeoutMs?: number; log?: (s: string) => void; signal?: AbortSignal }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const J = { "Content-Type": "application/json" };
interface ChatView { messages: unknown[]; turnInFlight?: boolean; turnError?: string | null }

async function getChat(base: string, id: string): Promise<ChatView> {
	const r = await fetch(`${base}/api/chats/${id}`, { signal: AbortSignal.timeout(20_000) });
	if (!r.ok) throw new Error(`GET chat ${r.status}`);
	return (await r.json()) as ChatView;
}

/** After a send: wait until no turn runs and the messages have not changed for `settleMs` (a woken follow-up turn would change them). */
export async function settle(base: string, id: string, settleMs: number, timeoutMs: number): Promise<{ view: ChatView; timedOut: boolean }> {
	const t0 = Date.now();
	let last = -1, stableSince = Date.now(), view = await getChat(base, id);
	while (Date.now() - t0 < timeoutMs) {
		await sleep(1500);
		view = await getChat(base, id);
		const n = view.messages.length;
		if (n !== last || view.turnInFlight) { last = n; stableSince = Date.now(); }
		else if (Date.now() - stableSince >= settleMs) return { view, timedOut: false };
	}
	return { view, timedOut: true };
}

async function post(base: string, body: unknown, timeoutMs: number): Promise<number> {
	const r = await fetch(`${base}/api/chat`, { method: "POST", headers: J, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
	// Read the stream to its end: the turn runs until the body closes.
	try { await r.text(); } catch { /* a cut stream is judged by settle() */ }
	return r.status;
}

/** The learner's words as the answer to the pending card: an option number picks that option, "idk" is a don't-know, anything else is text. */
export function cardAnswer(pending: { tool: string; input: unknown }, words: string, now = new Date()): Record<string, unknown> {
	const input = (pending.input ?? {}) as { question?: string; prompt?: string; options?: { label?: string; value?: string }[] };
	const options = (input.options ?? []).map((o, i) => ({ index: i + 1, label: String(o.label ?? ""), value: String(o.value ?? o.label ?? "") }));
	const dontKnow = /\b(idk|dont know|don't know|no idea)\b/i.test(words) && !/^\d/.test(words.trim());
	const pick = options.length ? options.find((o) => o.index === Number(words.trim().match(/^\d+/)?.[0])) ?? (dontKnow ? undefined : options[0]) : undefined;
	return {
		kind: toolQuestionKind(pending.tool), tool: pending.tool, questionText: String(input.question ?? input.prompt ?? ""),
		...(options.length ? { options: options.map(({ index, label }) => ({ index, label })) } : {}),
		dontKnow, answers: pick && !dontKnow ? [pick] : [], ...(options.length ? {} : { text: words }), answeredAt: now.toISOString(),
	};
}

export async function playScenario(sc: Scenario, opts: PlayOptions): Promise<PlayResult> {
	const base = opts.state.url, log = opts.log ?? (() => {});
	const turns = opts.turns ?? sc.turns, settleMs = opts.settleMs ?? 6000, timeout = opts.turnTimeoutMs ?? 240_000;
	const created = await fetch(`${base}/api/chats`, { method: "POST", headers: J, body: JSON.stringify({ title: sc.title }), signal: AbortSignal.timeout(30_000) });
	if (!created.ok) throw new Error(`create chat ${created.status}`);
	const chatId = ((await created.json()) as { id: string }).id;
	const errors: string[] = [];
	let lines: TurnLine[] = [], ended = "ran all turns", done = 0;
	for (let turn = 1; turn <= turns; turn++) {
		if (opts.signal?.aborted) { ended = "aborted"; break; }
		let view = await getChat(base, chatId);
		const pending = danglingQuestionOf(view.messages as never);
		const words = sc.opening[turn - 1] ?? (await nextLearnerWords(sc, lines, turn, opts.engine, opts.signal));
		log(`  turn ${turn}${pending ? ` (card ${pending.tool})` : ""}: ${words.slice(0, 90)}`);
		const body = pending ? { chatId, input: { type: "answer", toolCallId: pending.toolCallId, answer: cardAnswer(pending, words) } } : { chatId, input: { type: "text", text: words } };
		const status = await post(base, body, timeout).catch((e) => { errors.push(`turn ${turn}: ${e instanceof Error ? e.message : String(e)}`); return 0; });
		if (status === 409) { errors.push(`turn ${turn}: a turn was still running (409)`); await settle(base, chatId, settleMs, timeout); }
		else if (status >= 400) { errors.push(`turn ${turn}: HTTP ${status}`); ended = `stopped: HTTP ${status}`; break; }
		const s = await settle(base, chatId, settleMs, timeout);
		view = s.view;
		if (s.timedOut) { errors.push(`turn ${turn}: did not settle in ${Math.round(timeout / 1000)} s`); ended = "stopped: a turn did not settle"; lines = visibleLines(view.messages); break; }
		if (view.turnError) errors.push(`turn ${turn}: ${String(view.turnError).slice(0, 160)}`);
		lines = visibleLines(view.messages);
		done = turn;
	}
	// The disk copy is the fuller record (held drafts and tool results); prefer it when the sandbox's data folder is readable.
	try { const f = path.join(opts.state.dataDir, "chats", `${chatId}.json`); if (fs.existsSync(f)) lines = visibleLines((JSON.parse(fs.readFileSync(f, "utf8")) as { messages: unknown[] }).messages); } catch { /* keep the HTTP view */ }
	return { chatId, lines, turns: done, errors, ended };
}
