/**
 * Study time measured by the server from the conversation itself (not from a browser clock).
 *
 * A study session is a stretch of a chat: its messages' timestamps, split wherever the learner was silent for
 * SESSION_QUIET_MIN. Its minutes are the engaged minutes of that stretch (engaged-time.ts: any gap counted at most 10
 * minutes, so a tab left open adds nothing). A stretch that has gone quiet is credited to StudyFlow by itself, once:
 * its id comes from the chat and the stretch's first message, so the same stretch always has the same id, and the
 * outbox never takes one id twice. Finish measures the same way and only adds what is not credited yet.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { SESSION_QUIET_MIN, sessionTimes, timeSegments, type TimeSegment } from "../core/engaged-time.ts";
import { chatStore } from "../store/chats.ts";
import { getFolder } from "../store/folders.ts";
import { recordEngagedSession, studySessions } from "./studyflow.ts";

/** A quiet stretch is credited by the sweep only while it is this recent: StudyFlow dates a log by when it receives it. */
export const CREDIT_WITHIN_MS = 3 * 3_600_000;
export const SWEEP_MS = 60_000;

/** The stable id of one stretch of one conversation. */
export function segmentId(chat: string, startMs: number): string {
	return "e" + crypto.createHash("sha1").update(`${chat}|${Math.round(startMs)}`).digest("hex").slice(0, 9);
}

/** Minutes of a stretch already credited, and whether an older record (from the browser timer) already covers it. */
export function creditedOf(chat: string, seg: TimeSegment, id: string): { minutes: number; legacy: boolean } {
	const mine = studySessions().filter((s) => s.chat === chat);
	const minutes = mine.filter((s) => s.seg === id).reduce((a, s) => a + s.minutes, 0);
	const legacy = mine.some((s) => !s.seg && Date.parse(s.at) >= seg.startMs);
	return { minutes, legacy };
}

/** The chat's latest stretch, measured now, for Finish. Null when the conversation shows no two events. */
export function measureOpenSession(chat: string): { seg: string; engagedMin: number; uncreditedMin: number } | null {
	const segs = timeSegments(sessionTimes(chatStore.getChat(chat)?.messages ?? []));
	const last = segs[segs.length - 1];
	if (!last) return null;
	const seg = segmentId(chat, last.startMs);
	const done = creditedOf(chat, last, seg);
	const engagedMin = Math.floor(last.engagedMin);
	return { seg, engagedMin, uncreditedMin: Math.max(0, engagedMin - Math.ceil(done.minutes)) };
}

/**
 * Credit every conversation stretch that has gone quiet and has minutes not yet credited. Safe to run any number of times.
 * Returns the sessions it recorded.
 */
export function creditQuietSessions(now = Date.now()): { id: string; chat: string; minutes: number }[] {
	const out: { id: string; chat: string; minutes: number }[] = [];
	let files: string[] = [];
	try { files = fs.readdirSync(PATHS.chats).filter((f) => f.endsWith(".json")); } catch { return out; }
	for (const f of files) {
		let mtime = 0;
		try { mtime = fs.statSync(path.join(PATHS.chats, f)).mtimeMs; } catch { continue; }
		if (now - mtime > CREDIT_WITHIN_MS + SESSION_QUIET_MIN * 60_000) continue;
		const chat = f.slice(0, -5);
		const rec = chatStore.getChat(chat);
		if (!rec?.folder) continue;
		const folder = getFolder(rec.folder);
		if (!folder) continue;
		for (const seg of timeSegments(sessionTimes(rec.messages ?? []))) {
			if (now - seg.endMs <= SESSION_QUIET_MIN * 60_000) continue; // still going
			if (now - seg.endMs > CREDIT_WITHIN_MS) continue; // too old to date honestly: left to the correction report
			const id = segmentId(chat, seg.startMs);
			const done = creditedOf(chat, seg, id);
			if (done.legacy) continue;
			const minutes = Math.floor(seg.engagedMin) - Math.ceil(done.minutes);
			if (minutes < 1) continue;
			const n = studySessions().filter((s) => s.seg === id).length;
			const made = recordEngagedSession({ id: n ? `${id}-${n}` : id, minutes, label: rec.title || folder.title, folder: rec.folder, chat, seg: id, atMs: seg.endMs });
			if (made) out.push({ id: made.id, chat, minutes: made.minutes });
		}
	}
	return out;
}

type SweepMem = { timer: ReturnType<typeof setInterval> | null };
const sweep: SweepMem = ((globalThis as typeof globalThis & { __lhStudyTime?: SweepMem }).__lhStudyTime ??= { timer: null });

/** Start the quiet-session sweep once per server (instrumentation.ts). */
export function startStudyTimeSweep(): void {
	if (sweep.timer) return;
	const run = () => { try { creditQuietSessions(); } catch { /* the next pass tries again */ } };
	sweep.timer = setInterval(run, SWEEP_MS);
	sweep.timer.unref?.();
	setTimeout(run, 8_000).unref?.();
}
