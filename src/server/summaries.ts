/**
 * The summaries family (src/core/summaries.ts has the pure parts): the Today briefing, the session recaps (with the
 * smarter session title) and the concept lines. Three rules hold for all of them.
 *
 *  1. NEVER ON A PAGE LOAD. A read answers from the cache at once. When what a text is written from has changed (its
 *     input key), one background job rewrites it; the page asks again a moment later. Nothing waits on a model.
 *  2. CACHED BY INPUT. Each entry stores the key of its inputs. The same key is never written twice; a failed
 *     attempt is remembered for FAIL_BACKOFF_MS so a broken model setup is not hammered.
 *  3. CHEAP. Every text is written by the "extractor" role, which draws on the small "cheap" model slot (Settings,
 *     Models); its per-role override works as for any background role. No setting of its own is needed.
 */
import { courseCodeRules, shownCourseName } from "../core/course-name.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import { sessionMarkdown } from "../core/session-markdown.ts";
import {
	BRIEFING_SYSTEM, CONCEPT_SYSTEM, RECAP_SYSTEM, briefingActions, briefingFacts, briefingKey, briefingPrompt, cleanBriefing, inventedToken, plainBriefing, cleanConceptLine, conceptPrompt, hashKey, SUMMARY_VERSION,
	isPlaceholderTitle, parseRecap, recapPrompt, type BriefingAction, type Recap,
} from "../core/summaries.ts";
import { type CompanionInput } from "../core/companion.ts";
import type { PiEngine } from "../agent/models.ts";
import { runSubagent } from "../agent/subagents/pi-run.ts";
import { withFeature } from "../agent/call-guard.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { lessonReports } from "../store/learner.ts";
import { getFolder, listFolders } from "../store/folders.ts";
import { stores } from "./stores.ts";
import { extractChat, scheduleMemory, sweepMemory } from "./learner-memory.ts";
import { companionInput } from "./companion.ts";
import { conceptMap, conceptPayload } from "./library.ts";
import { retentionFor } from "./retention.ts";

export const FAIL_BACKOFF_MS = 10 * 60_000;
/** A session is "over" for its recap after this much quiet (a Finish or a finished lesson does not wait). */
export const IDLE_MS = 2 * 60_000;
const MIN_LEARNER_MESSAGES = 2;

// ─── The one model call ──────────────────────────────────────────────────

/** Writes one text. Injectable for tests; the default is the cheap background engine, one turn, no tools. */
export type Writer = (system: string, prompt: string) => Promise<string>;

const liveWriter: Writer = async (system, prompt) => {
	// Late import: chat-handler imports this module (the settle hook), so the engine is fetched when needed.
	const { engineForRole } = await import("./chat-handler.ts");
	const engine: PiEngine | undefined = engineForRole("extractor");
	if (!engine) throw new Error("No model is set up.");
	const { text } = await runSubagent([], { role: "extractor", engine, prompt, systemPrompt: system, maxTurns: 1 });
	return text;
};
let writer: Writer = liveWriter;
/** Test seam: replace the model call; returns a restore function. */
export function setWriter(w: Writer | null): () => void {
	const before = writer;
	writer = w ?? liveWriter;
	return () => { writer = before; };
}

/** How many model calls the family has made (a test and monitoring aid, not state anyone depends on). */
let calls = 0;
export const summaryCalls = () => calls;
const write: Writer = (system, prompt) => { calls++; return writer(system, prompt); };

// ─── The cache: one small JSON file per kind ─────────────────────────────

interface Entry<T> { key: string; value: T; at: string }
interface Failure { key: string; at: number }
interface Book<T> { entries: Record<string, Entry<T>> }

const file = (kind: string) => path.join(PATHS.data, "summaries", `${kind}.json`);
function readBook<T>(kind: string): Book<T> {
	try {
		const b = JSON.parse(fs.readFileSync(file(kind), "utf8")) as Book<T>;
		return b && typeof b.entries === "object" && b.entries ? b : { entries: {} };
	} catch { return { entries: {} }; }
}
function putEntry<T>(kind: string, id: string, entry: Entry<T>): void {
	const b = readBook<T>(kind);
	b.entries[id] = entry;
	fs.mkdirSync(path.dirname(file(kind)), { recursive: true });
	writeFileAtomicSync(file(kind), JSON.stringify(b), { allowInPlaceFallback: true });
}
export const cachedEntry = <T>(kind: string, id: string): Entry<T> | undefined => readBook<T>(kind).entries[id];

// Process-wide (globalThis: Next compiles each route as its own entry), so two routes never write one text twice.
const G = globalThis as unknown as { __lhSummaries?: { running: Map<string, Promise<void>>; failed: Map<string, Failure>; timers: Map<string, ReturnType<typeof setTimeout>> } };
const state = (G.__lhSummaries ??= { running: new Map(), failed: new Map(), timers: new Map() });

/**
 * Brings one entry up to date in the background: no-op when the cached key is the wanted key, when it is being written
 * already, or when this key failed recently. Resolves when the job has finished (callers need not await it).
 */
function refresh<T>(kind: string, id: string, key: string, make: () => Promise<T | null>, after?: (v: T) => void): Promise<void> {
	const slot = `${kind}:${id}`;
	if (cachedEntry<T>(kind, id)?.key === key) return Promise.resolve();
	const running = state.running.get(slot);
	if (running) return running;
	const failed = state.failed.get(slot);
	if (failed && failed.key === key && Date.now() - failed.at < FAIL_BACKOFF_MS) return Promise.resolve();
	const job = (async () => {
		try {
			// Named in the usage ledger (summary:recaps, summary:briefing, summary:concepts): a background line says whose it is.
			const value = await withFeature(`summary:${kind}`, `summary:${slot}`, make);
			if (value === null) { console.warn(`[summaries] ${slot}: the model's answer was empty or unusable; retry in ${FAIL_BACKOFF_MS / 60_000} min`); state.failed.set(slot, { key, at: Date.now() }); return; }
			state.failed.delete(slot);
			putEntry<T>(kind, id, { key, value, at: new Date().toISOString() });
			after?.(value);
		} catch (e) { console.warn(`[summaries] ${slot} failed: ${e instanceof Error ? e.message : String(e)}`); state.failed.set(slot, { key, at: Date.now() }); }
	})().finally(() => { state.running.delete(slot); });
	state.running.set(slot, job);
	return job;
}

// ─── Today briefing ──────────────────────────────────────────────────────

export interface Briefing { text: string; /** The local date it was written for. */ day?: string; actions: BriefingAction[]; at: string; /** Written by code, not by the model (its answer was unusable or stated something the facts do not). */ plain?: boolean }
export interface BriefingAnswer { briefing: Briefing | null; /** A newer one is being written; ask again shortly. */ refreshing: boolean; /** The facts have changed since this text was written. */ outdated: boolean }

function dueCount(now: Date): number {
	try { return retentionFor(conceptMap(), now).due.length; } catch { return 0; }
}

/** The key the briefing should have right now, as last computed by a check, with the code-written version of it. */
let latestBriefingKey: string | null = null;
let latestPlain: { key: string; briefing: Briefing } | null = null;

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Model calls made for the briefing per local day (a log line each, so the cost is visible). */
const briefingCalls = { day: "", n: 0 };
export const briefingCallsToday = (now = new Date()) => (briefingCalls.day === dayOf(now) ? briefingCalls.n : 0);

/** Rewrites the briefing when the facts it states changed. Slow (it reads StudyFlow), so only ever called in the background. */
export async function refreshBriefing(now = new Date(), input?: CompanionInput): Promise<void> {
	const inp = input ?? await companionInput(now);
	const due = dueCount(now);
	// A StudyFlow that has never answered is not a calendar to write from; wait for a real reading.
	if (inp.connected && inp.blocks.length === 0 && inp.stale) return;
	const key = briefingKey(inp, due);
	latestBriefingKey = key;
	const actions = briefingActions(inp, due);
	latestPlain = { key, briefing: { text: plainBriefing(inp, due), actions, at: now.toISOString(), day: dayOf(now), plain: true } };
	// The buttons (cards due, nearest exam) follow the clock and the reviews, never the model: kept current without a call.
	const have = cachedEntry<Briefing>("briefing", "today");
	if (have && have.key === key && JSON.stringify(have.value.actions) !== JSON.stringify(actions)) putEntry<Briefing>("briefing", "today", { ...have, value: { ...have.value, actions } });
	await refresh<Briefing>("briefing", "today", key, async () => {
		const facts = briefingFacts(inp, due);
		let text: string | null = null;
		const day = dayOf(now);
		if (briefingCalls.day !== day) { briefingCalls.day = day; briefingCalls.n = 0; }
		briefingCalls.n++;
		console.info(`[summaries] briefing model call ${briefingCalls.n} on ${day}`);
		try { text = cleanBriefing(await write(BRIEFING_SYSTEM, briefingPrompt(facts))); }
		catch (e) { console.warn(`[summaries] briefing model: ${e instanceof Error ? e.message : String(e)}`); }
		const bad = text ? inventedToken(text, facts) : null;
		if (bad) console.warn(`[summaries] briefing stated "${bad}", which is not a fact; using the plain sentence. Text: ${text}`);
		const plain = !text || Boolean(bad);
		return { text: plain ? plainBriefing(inp, due) : text!, day: dayOf(now), actions, at: new Date().toISOString(), ...(plain ? { plain: true } : {}) };
	});
}

let lastBriefingCheck = 0;
let checking = false;
/** What Today shows: the cached briefing at once, and (at most once a minute) a background check whether it is out of date. */
export function readBriefing(now = new Date()): BriefingAnswer {
	const entry = cachedEntry<Briefing>("briefing", "today");
	const t = Date.now();
	if (!checking && t - lastBriefingCheck > 60_000) {
		lastBriefingCheck = t;
		checking = true;
		void refreshBriefing(now).catch(() => undefined).finally(() => { checking = false; });
	}
	// The model writes about once a day, when the plan changed. Until the new text is ready a text of another day is never shown,
	// and one the plan has since changed under is replaced by the code-written version of the current plan: never an outdated claim.
	const otherDay = Boolean(entry && (entry.value.day ?? dayOf(new Date(entry.at))) !== dayOf(now));
	const outdated = Boolean(entry && (otherDay || (latestBriefingKey && entry.key !== latestBriefingKey)));
	let briefing = entry?.value ?? null;
	if (outdated) briefing = latestPlain && latestPlain.key === latestBriefingKey && latestPlain.briefing.day === dayOf(now) ? latestPlain.briefing : null;
	return { briefing, refreshing: checking, outdated };
}
/** Test aid: forget that the briefing was just checked. */
export const resetBriefingThrottle = () => { lastBriefingCheck = 0; checking = false; latestBriefingKey = null; latestPlain = null; briefingCalls.day = ""; briefingCalls.n = 0; };

// ─── Session recap and title ─────────────────────────────────────────────

export interface StoredRecap extends Recap { /** The title the app gave the session when it was first recapped. */ originalTitle: string; /** The title this module last set; a different title now means the learner renamed it. */ appliedTitle?: string; /** The subject (course and lesson) the applied title was written for; the title settles until it changes. */ titleFor?: string }

export function recapOf(chatId: string): StoredRecap | undefined { return cachedEntry<StoredRecap>("recaps", chatId)?.value; }
/** The one-line recap of every session that has one, for the session list. */
export function recapLines(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [id, e] of Object.entries(readBook<StoredRecap>("recaps").entries)) out[id] = e.value.line;
	return out;
}

const learnerTurns = (messages: readonly unknown[]) => messages.filter((m) => (m as { role?: string }).role === "user").length;

/** The transcript a recap is written from: the start and the end of the session, so a long one stays cheap. */
function transcriptOf(messages: Parameters<typeof sessionMarkdown>[0]): string {
	const md = sessionMarkdown(messages, { anchors: false });
	return md.length <= 7000 ? md : `${md.slice(0, 1500)}\n\n[...]\n\n${md.slice(-5500)}`;
}

export function recapKeyOf(chatId: string): string | undefined {
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) return undefined;
	return hashKey([SUMMARY_VERSION, chat.messages.length, transcriptOf(chat.messages).slice(-1500)]);
}

/** Whether the session has anything to recap: a real exchange, not an opening alone. */
export function recappable(chatId: string): boolean {
	const chat = stores.chatStore.getChat(chatId);
	return Boolean(chat && chat.kind !== "companion" && !chat.planner && learnerTurns(chat.messages) >= MIN_LEARNER_MESSAGES);
}

/** Writes (or updates) the recap of one session now, and gives it its title. Resolves when done; never throws. */
export async function writeRecap(chatId: string): Promise<void> {
	const chat = stores.chatStore.getChat(chatId);
	if (!chat || !recappable(chatId)) return;
	const key = recapKeyOf(chatId)!;
	await refresh<StoredRecap>("recaps", chatId, key, async () => {
		const folder = chat.folder ? getFolder(chat.folder) : null;
		const lesson = folder?.lessons.find((l) => l.id === chat.lesson);
		const report = lessonReports().filter((r) => r.chatId === chatId).pop();
		const held = report ? [report.skills.length ? `showed ${report.skills.map((s) => `${s.skill} (${s.held})`).join(", ")}` : "", report.misconceptions.length ? `still open: ${report.misconceptions.map((m) => `"${m.said}"`).join("; ")}` : ""].filter(Boolean).join("; ") : undefined;
		const recap = parseRecap(await write(RECAP_SYSTEM, recapPrompt({
			codes: courseCodeRules(listFolders()), transcript: transcriptOf(chat.messages), kind: chat.kind === "practice" ? "practice" : "teach",
			...(folder ? { course: shownCourseName(folder) } : {}), ...(lesson ? { lesson: lesson.title } : {}), ...(held ? { held } : {}), currentTitle: chat.title,
		})));
		if (!recap) return null;
		const before = recapOf(chatId);
		return { ...recap, originalTitle: before?.originalTitle ?? chat.title, ...(before?.appliedTitle ? { appliedTitle: before.appliedTitle } : {}), ...(before?.titleFor !== undefined ? { titleFor: before.titleFor } : {}) };
	}, (value) => applyTitle(chatId, value));
	emit("chats-changed", {});
}

/** The smart title replaces the app's own title, never one the learner wrote: a title that is neither the original nor the one set here was typed. */
function applyTitle(chatId: string, value: StoredRecap): void {
	const chat = stores.chatStore.getChat(chatId);
	if (!chat || chat.titleByUser || !value.title || value.title === chat.title) return;
	// A title settles: once one has been set for this subject (course + lesson) it is not rewritten each turn. A new lesson or course retitles.
	const subject = `${chat.folder ?? ""}/${chat.lesson ?? ""}`;
	if (value.appliedTitle && value.titleFor === subject) return;
	const mine = chat.title === value.originalTitle || chat.title === value.appliedTitle;
	if (!mine && !isPlaceholderTitle(chat.title)) return;
	stores.chatStore.renameChat(chatId, value.title);
	putEntry<StoredRecap>("recaps", chatId, { key: cachedEntry<StoredRecap>("recaps", chatId)?.key ?? "", value: { ...value, appliedTitle: value.title, titleFor: subject }, at: new Date().toISOString() });
}

/**
 * Called when a turn settles (a cheap, synchronous check; the model is only reached after the session has been quiet
 * for IDLE_MS, or at once for a finished lesson). The timer is unref'ed and replaced by the next turn.
 */
export function noteSettled(chatId: string, idleMs = IDLE_MS): void {
	// The learner's memory is written from every kind of chat (a companion chat too), by its own timer and its own cap.
	scheduleMemory(chatId, idleMs);
	if (process.env.NODE_ENV !== "test") void sweepMemory().catch(() => undefined);
	try {
		if (!recappable(chatId)) return;
		const chat = stores.chatStore.getChat(chatId)!;
		const done = Boolean(chat.folder && chat.lesson && getFolder(chat.folder)?.lessons.find((l) => l.id === chat.lesson)?.status === "done");
		const old = state.timers.get(chatId);
		if (old) clearTimeout(old);
		const timer = setTimeout(() => { state.timers.delete(chatId); void writeRecap(chatId); }, done ? 3000 : idleMs);
		timer.unref?.();
		state.timers.set(chatId, timer);
	} catch { /* a recap is never worth breaking a turn */ }
}

/** The session was finished by the learner (the Finish button): recap now. */
export const finishRecap = async (chatId: string): Promise<void> => { await writeRecap(chatId); if (process.env.NODE_ENV !== "test") await extractChat(chatId); };

export interface RecapAnswer { recap: StoredRecap | null; /** The session has changed since the recap, or has none yet and is old enough to have one. */ stale: boolean }
/** What the chat shows: the cached recap, and a background rewrite when the session moved on and has been quiet. */
export function readRecap(chatId: string, nowMs = Date.now()): RecapAnswer {
	const chat = stores.chatStore.getChat(chatId);
	const entry = cachedEntry<StoredRecap>("recaps", chatId);
	if (!chat || !recappable(chatId)) return { recap: entry?.value ?? null, stale: false };
	const stale = entry?.key !== recapKeyOf(chatId);
	const quiet = nowMs - Date.parse(chat.updatedAt) >= IDLE_MS && !state.running.has(`recaps:${chatId}`);
	if (stale && quiet) void writeRecap(chatId);
	return { recap: entry?.value ?? null, stale };
}

// ─── Concept line ────────────────────────────────────────────────────────

export interface ConceptLine { line: string }
export interface ConceptLineAnswer { line: string | null; refreshing: boolean; /** No line for the current material yet: the panel may ask for one (POST) once the learner has stayed on the concept. */ stale?: boolean }

/** What the line is written from: the material's definitions and snippets, the courses and their exam dates, the links. */
function conceptInputs(name: string) {
	const payload = conceptPayload(name);
	if (!payload) return undefined;
	const c = payload.concept;
	const titles = new Map(listFolders().map((f) => [f.slug, f]));
	const courses = (c.folders ?? []).map((s) => titles.get(s)).filter((f): f is NonNullable<typeof f> => Boolean(f)).map((f) => ({ title: shownCourseName(f), ...(f.examDate ? { examDate: f.examDate.slice(0, 10) } : {}) }));
	const definitions = payload.definitions.map((d) => d.definition);
	const snippets = (c.docs ?? []).map((d) => d.snippet).filter(Boolean);
	const ok = c.links.filter((l) => l.evidence !== "statistical" && l.evidence !== "suggested");
	const needs = ok.filter((l) => l.role === "needs").map((l) => l.other).slice(0, 4);
	const usedFor = ok.filter((l) => l.role === "leads-to" || l.role === "used-for").map((l) => l.other).slice(0, 4);
	return { name: c.name, courses, definitions, snippets, needs, usedFor };
}

/** At most this many concept lines are written per CONCEPT_LINE_WINDOW_MS: clicking through a map costs a few calls, never one per node. */
export const CONCEPT_LINE_CAP = 4;
export const CONCEPT_LINE_WINDOW_MS = 10 * 60_000;
const conceptWrites: number[] = [];

/** The cached line at once. READING NEVER WRITES (a GET is no learner request for tokens); see requestConceptLine. Null when there is no material to write from. */
export function readConceptLine(name: string): ConceptLineAnswer {
	const inp = conceptInputs(name);
	if (!inp) return { line: null, refreshing: false };
	const slot = `concepts:${inp.name}`;
	const key = hashKey([SUMMARY_VERSION, inp]);
	const entry = cachedEntry<ConceptLine>("concepts", inp.name);
	// With no definition or snippet there is nothing of the learner's own to say; keep the panel's own account.
	if (!inp.definitions.length && !inp.snippets.length) return { line: null, refreshing: false };
	const outdated = entry?.key !== key;
	const writing = state.running.has(slot);
	return { line: entry?.value.line ?? null, refreshing: outdated && writing, stale: outdated && !writing && !state.failed.has(slot) };
}

/** The learner stayed on a concept whose line is missing or out of date: write it in the background (capped), then the panel asks again. */
export function requestConceptLine(name: string, now = Date.now()): ConceptLineAnswer {
	const inp = conceptInputs(name);
	if (!inp || (!inp.definitions.length && !inp.snippets.length)) return readConceptLine(name);
	const key = hashKey([SUMMARY_VERSION, inp]);
	if (cachedEntry<ConceptLine>("concepts", inp.name)?.key !== key && !state.running.has(`concepts:${inp.name}`)) {
		while (conceptWrites.length && now - conceptWrites[0]! > CONCEPT_LINE_WINDOW_MS) conceptWrites.shift();
		if (conceptWrites.length < CONCEPT_LINE_CAP) {
			conceptWrites.push(now);
			void refresh<ConceptLine>("concepts", inp.name, key, async () => {
				const line = cleanConceptLine(await write(CONCEPT_SYSTEM, conceptPrompt(inp)));
				return line ? { line } : null;
			});
		}
	}
	const a = readConceptLine(name);
	return { ...a, stale: false };
}

/** Test aid: drop in-memory job state. */
export function resetSummaryState(): void {
	state.running.clear(); state.failed.clear();
	for (const t of state.timers.values()) clearTimeout(t);
	state.timers.clear();
	lastBriefingCheck = 0; checking = false; latestBriefingKey = null;
	conceptWrites.length = 0;
}
