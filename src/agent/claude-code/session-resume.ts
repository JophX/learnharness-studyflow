import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { PATHS } from "../../../config.ts";

/**
 * Opt-in CLI session resume (cost, 7 Nov). Today every turn spawns a fresh CLI and replays the whole history as one
 * text block, which the cache WRITES (1.25x) each turn. With a CLI session per chat the CLI holds the history as real
 * messages and the cache READS it (0.1x).
 *
 * The app's history is not append-only (compaction, rebinds, edits, regenerations, deletes), so resume is the SAFE
 * variant: a chat keeps a session id plus a fingerprint of the app-side history the session has seen. A turn resumes
 * only when the app history is exactly that history plus appended user messages, under the same configuration.
 * Anything else, or any resume failure, starts a fresh session with today's full replay and re-fingerprints.
 */

/** Default OFF: the fake-CLI tests prove the fallbacks, but resume against the real CLI is still unmeasured. */
export function resumeEnabled(): boolean {
	return process.env.LH_CLI_SESSION_RESUME === "1";
}

/** Resumed turns append a context block when it changed; past this many a fresh replay resets the pile. */
export const MAX_CONTEXT_BLOCKS = 6;

type Registry = { eligible: Set<string>; busy: Map<string, symbol> };
function registry(): Registry {
	const g = globalThis as typeof globalThis & { __lhCliSessions?: Registry };
	return (g.__lhCliSessions ??= { eligible: new Set(), busy: new Map() });
}

/** Only real chats persist a session; headless runs use throwaway ids and must never leave files. */
export function markResumableSession(sessionId: string): void {
	registry().eligible.add(sessionId);
}

export function isResumableSession(sessionId: string | undefined): sessionId is string {
	return !!sessionId && registry().eligible.has(sessionId);
}

const hash = (value: unknown): string => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");

export const fingerprint = (conversation: unknown[]): string => hash(conversation);

type SessionState = {
	uuid: string;
	/** False while a turn is running or after anything went wrong: the next turn starts fresh. */
	valid: boolean;
	count: number;
	hash: string;
	configKey: string;
	contextHash: string | null;
	contextBlocks: number;
};

/**
 * One chat runs several kinds of call under its id (the teacher, background workers: different prompt and tools).
 * Each configuration gets its own slot, so a background call can never reset the chat's session (the live check of
 * 7 Nov: they shared one state and kept invalidating each other). A chat keeps at most MAX_SLOTS; the least recent goes.
 */
export const MAX_SLOTS = 3;
const chatDir = (sessionId: string) => join(PATHS.data, "cli-sessions", sessionId.replace(/[^A-Za-z0-9_-]/g, "_"));
export const slotOf = (configKey: string) => configKey.slice(0, 16);
export function sessionDir(sessionId: string, slot: string): string {
	return join(chatDir(sessionId), slot);
}
const stateFile = (sessionId: string, slot: string) => join(sessionDir(sessionId, slot), "state.json");

function slots(sessionId: string): string[] {
	try { return readdirSync(chatDir(sessionId)); } catch { return []; }
}

export function readSessionState(sessionId: string, slot: string): SessionState | null {
	try {
		const state = JSON.parse(readFileSync(stateFile(sessionId, slot), "utf8")) as Partial<SessionState>;
		if (typeof state.uuid !== "string" || typeof state.count !== "number" || typeof state.hash !== "string" || typeof state.configKey !== "string") return null;
		return { uuid: state.uuid, valid: state.valid === true, count: state.count, hash: state.hash, configKey: state.configKey, contextHash: state.contextHash ?? null, contextBlocks: state.contextBlocks ?? 0 };
	} catch { return null; }
}

function writeSessionState(sessionId: string, slot: string, state: SessionState): void {
	mkdirSync(sessionDir(sessionId, slot), { recursive: true });
	writeFileSync(stateFile(sessionId, slot), JSON.stringify(state));
}

function dropOldSlots(sessionId: string, keep: string): void {
	const others = slots(sessionId).filter((slot) => slot !== keep).map((slot) => {
		let at = 0;
		try { at = statSync(stateFile(sessionId, slot)).mtimeMs; } catch { /* no state: oldest */ }
		return { slot, at };
	}).sort((a, b) => b.at - a.at);
	for (const { slot } of others.slice(MAX_SLOTS - 1)) {
		const state = readSessionState(sessionId, slot);
		if (state) removeCliRecord(state.uuid);
		rmSync(sessionDir(sessionId, slot), { recursive: true, force: true });
	}
}

/** The CLI keeps its own record under its config dir, keyed by working directory; removing by uuid needs no knowledge of the encoding. */
function removeCliRecord(uuid: string): void {
	const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
	let entries: string[];
	try { entries = readdirSync(projects); } catch { return; }
	for (const entry of entries) {
		rmSync(join(projects, entry, `${uuid}.jsonl`), { force: true });
		rmSync(join(projects, entry, uuid), { recursive: true, force: true });
	}
}

/** Deletes everything a chat's CLI session left: our folder and the CLI's record. Synchronous, never throws (chat deletion calls it). */
export function forgetCliSession(sessionId: string): void {
	try {
		for (const slot of slots(sessionId)) {
			const state = readSessionState(sessionId, slot);
			if (state) removeCliRecord(state.uuid);
		}
		rmSync(chatDir(sessionId), { recursive: true, force: true });
	} catch { /* best effort: a leftover file is not worth failing a chat deletion */ }
	registry().eligible.delete(sessionId);
}

export type SessionPlan = {
	sessionId: string;
	slot: string;
	mode: "fresh" | "resume";
	uuid: string;
	cwd: string;
	/** Resume only: index in the conversation where the unseen messages start. */
	from: number;
	/** Whether this turn's session context block goes into the message (always on fresh). */
	sendContext: boolean;
	token: symbol;
	configKey: string;
	contextHash: string | null;
	contextBlocks: number;
	/** Why a fresh start was chosen (diagnostics and tests). */
	reason: string;
};

/**
 * Decides resume or fresh. `conversation` is conversationForReuse(messages) (system messages already excluded);
 * returns null when persistence does not apply (off, ineligible, or another turn of the chat is running).
 */
/**
 * What may follow a fingerprinted history: user messages, and, when that history ends on an assistant message with tool
 * calls (the CLI was holding them for the learner), the results of exactly those calls.
 */
function appendOnlyUserAndHeldResults(conversation: unknown[], count: number): boolean {
	const last = conversation[count - 1] as { role?: string; content?: unknown } | undefined;
	const held = new Set<string>(last?.role === "assistant" && Array.isArray(last.content) ? last.content.flatMap((b: { type?: string; id?: string }) => b?.type === "toolCall" && b.id ? [b.id] : []) : []);
	return conversation.slice(count).every((m) => {
		const message = m as { role?: string; toolCallId?: string };
		return message.role === "user" || (message.role === "toolResult" && !!message.toolCallId && held.has(message.toolCallId));
	});
}

export function planSession(sessionId: string | undefined, conversation: unknown[], configKey: string, context: string | undefined, forceFresh = false): SessionPlan | null {
	if (!resumeEnabled() || !isResumableSession(sessionId)) return null;
	const { busy } = registry();
	const slot = slotOf(configKey);
	const busyKey = `${sessionId}/${slot}`;
	if (busy.has(busyKey)) return null;
	const token = Symbol(busyKey);
	busy.set(busyKey, token);
	const contextHash = context ? hash(context) : null;
	try {
		const old = readSessionState(sessionId, slot);
		const base = { sessionId, slot, cwd: sessionDir(sessionId, slot), token, configKey };
		let reason = "";
		if (forceFresh) reason = "resume failed";
		else if (!old) reason = "no session";
		else if (!old.valid) reason = "previous turn did not finish cleanly";
		else if (conversation.length <= old.count) reason = "history is not longer than the fingerprinted history";
		else if (fingerprint(conversation.slice(0, old.count)) !== old.hash) reason = "history changed";
		else if (!appendOnlyUserAndHeldResults(conversation, old.count)) reason = "appended part is not only user messages and results of the held tool calls";
		else if (context && contextHash !== old.contextHash && old.contextBlocks >= MAX_CONTEXT_BLOCKS) reason = "session context pile reached its cap";
		if (!reason && old) {
			const sendContext = !!context && contextHash !== old.contextHash;
			// Mark invalid until the turn ends cleanly; a crash mid-turn then falls back to fresh.
			writeSessionState(sessionId, slot, { ...old, valid: false });
			return { ...base, mode: "resume", uuid: old.uuid, from: old.count, sendContext, contextHash, contextBlocks: old.contextBlocks + (sendContext ? 1 : 0), reason: "append-only" };
		}
		if (old) removeCliRecord(old.uuid);
		const uuid = randomUUID();
		writeSessionState(sessionId, slot, { uuid, valid: false, count: 0, hash: "", configKey, contextHash, contextBlocks: context ? 1 : 0 });
		dropOldSlots(sessionId, slot);
		return { ...base, mode: "fresh", uuid, from: 0, sendContext: true, contextHash, contextBlocks: context ? 1 : 0, reason };
	} catch (error) {
		busy.delete(busyKey);
		console.error("claude CLI session plan failed, using a fresh replay:", error);
		return null;
	}
}

/** Records the history this session has now seen; call only after the CLI exited cleanly with a final answer. */
export function commitSession(plan: SessionPlan, conversation: unknown[], release = true): void {
	if (registry().busy.get(`${plan.sessionId}/${plan.slot}`) !== plan.token) return;
	try {
		writeSessionState(plan.sessionId, plan.slot, { uuid: plan.uuid, valid: true, count: conversation.length, hash: fingerprint(conversation), configKey: plan.configKey, contextHash: plan.contextHash, contextBlocks: plan.contextBlocks });
	} catch (error) {
		console.error("claude CLI session commit failed:", error);
	}
	if (release) releaseSessionPlan(plan); // in the same step, so a reader of the committed state never sees the chat still busy
}

/** The session moves on (or failed): its recorded history no longer matches the CLI's file. */
export function invalidateSession(plan: SessionPlan): void {
	try {
		const state = readSessionState(plan.sessionId, plan.slot);
		if (state && state.uuid === plan.uuid) writeSessionState(plan.sessionId, plan.slot, { ...state, valid: false });
	} catch { /* the next turn then fails the fingerprint check anyway */ }
}

export function releaseSessionPlan(plan: SessionPlan): void {
	const { busy } = registry();
	const key = `${plan.sessionId}/${plan.slot}`;
	if (busy.get(key) === plan.token) busy.delete(key);
}
