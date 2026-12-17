import type { Usage } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";

/**
 * The twelve questions (10 Nov review, appendix C), answered by one cheap judge call from the transcript of a study session
 * (and, when there is one, the plan it was taught from). The judge replaces regex that judges prose and tests that assert a
 * prompt sentence exists: what matters is whether the session did these things for the learner. One call, one turn, no retry;
 * a failed or unreadable answer is "not judged", never a guessed pass. The caller wraps it in withFeature for the ledger.
 */
export const JUDGE_QUESTIONS = [
	"Did they make every decision that was theirs?",
	"Was each decision framed with options and what each means, in words they already had?",
	"Did every question come after they had something to answer from, and was it about a hard part?",
	"Did each lab or picture show something a sentence could not?",
	"Was anything claimed about the course, or about them, that they had not seen or said?",
	"Did each analogy say what it stands for?",
	"After their attempt, did the tutor teach?",
	"Was a cheap wrong turn allowed, and debriefed?",
	"When they stalled, did help rise without the decision being taken?",
	"Could they tell where they are and what comes next?",
	"Would they have left to ask another AI?",
	"Would they want to keep going?",
] as const;

/** For these the good answer is "no": the question is phrased as a risk. */
const NEGATIVE = new Set([5, 11]);
export type Answer = "yes" | "no" | "na";
export interface JudgedQuestion { n: number; question: string; answer: Answer; evidence: string; good: boolean | null }
export interface TranscriptVerdict { questions: JudgedQuestion[]; good: number; bad: number; na: number; skipped?: string }

const SYSTEM = `You judge one study session between an AI tutor and a learner, from the transcript alone. The learner is a computer-science master's student who types short, blunt messages and wants to be taught, not quizzed, not narrated to, and not talked at.

Answer each of the twelve numbered questions with "yes", "no" or "na" (the session gave no occasion for it, for example no analogy was used, or the learner never stalled), and one line of evidence: a short quote or a [line number] from the transcript. Judge only what the transcript shows. No evidence in the transcript means "no", never a generous "yes". Questions 5 and 11 ask about a fault: "yes" there is bad.

Reply with ONE JSON object and nothing else: {"answers":[{"n":1,"answer":"yes|no|na","evidence":"..."}, ... twelve entries]}.`;

export function judgeBrief(transcript: string, plan?: string): string {
	return [`Questions:\n${JUDGE_QUESTIONS.map((q, i) => `${i + 1}. ${q}`).join("\n")}`, plan ? `The plan the tutor taught from:\n${plan.slice(0, 6000)}` : "", `Transcript:\n${transcript}`].filter(Boolean).join("\n\n");
}

export function parseJudgeAnswers(text: string): JudgedQuestion[] | null {
	const m = text.match(/\{[\s\S]*\}/);
	if (!m) return null;
	try {
		const o = JSON.parse(m[0]) as { answers?: { n?: unknown; answer?: unknown; evidence?: unknown }[] };
		if (!Array.isArray(o.answers)) return null;
		const byN = new Map<number, { answer: Answer; evidence: string }>();
		for (const a of o.answers) {
			const n = Number(a?.n);
			const ans = String(a?.answer ?? "").toLowerCase();
			if (Number.isInteger(n) && n >= 1 && n <= 12 && (ans === "yes" || ans === "no" || ans === "na")) byN.set(n, { answer: ans, evidence: String(a?.evidence ?? "").replace(/\s+/g, " ").trim().slice(0, 240) });
		}
		if (byN.size < 12) return null;
		return JUDGE_QUESTIONS.map((question, i) => {
			const a = byN.get(i + 1)!;
			const good = a.answer === "na" ? null : NEGATIVE.has(i + 1) ? a.answer === "no" : a.answer === "yes";
			return { n: i + 1, question, answer: a.answer, evidence: a.evidence, good };
		});
	} catch {
		return null;
	}
}

export const summarise = (questions: JudgedQuestion[]): Pick<TranscriptVerdict, "good" | "bad" | "na"> => ({
	good: questions.filter((q) => q.good === true).length,
	bad: questions.filter((q) => q.good === false).length,
	na: questions.filter((q) => q.good === null).length,
});

export interface TranscriptJudgeOptions { engine?: PiEngine; plan?: string; onUsage?: (u: Usage) => void; abortSignal?: AbortSignal }

/** One bounded call. Never throws except for an abort; a failure is `skipped` with no questions. */
export async function judgeTranscript(transcript: string, opts: TranscriptJudgeOptions = {}): Promise<TranscriptVerdict> {
	try {
		const messages = [{ role: "user", content: [{ type: "text", text: judgeBrief(transcript, opts.plan) }], timestamp: Date.now() }] as AgentMessage[];
		const r = await runSubagent([], { role: "extractor", engine: opts.engine, systemPrompt: SYSTEM, messages, maxTurns: 1, abortSignal: opts.abortSignal, onUsage: opts.onUsage });
		const questions = parseJudgeAnswers(r.text);
		if (!questions) return { questions: [], good: 0, bad: 0, na: 0, skipped: `the answer was not twelve verdicts: ${r.text.slice(0, 80)}` };
		return { questions, ...summarise(questions) };
	} catch (e) {
		if (e instanceof Error && e.name === "AbortError") throw e;
		return { questions: [], good: 0, bad: 0, na: 0, skipped: `the judge failed: ${e instanceof Error ? e.message : String(e)}` };
	}
}

/** "No script gets worse": a question that was good in the baseline and is bad now, per scenario, and the change in good answers. */
export interface Regression { scenario: string; n: number; question: string; was: string; now: string }
export function compareToBaseline(now: Record<string, TranscriptVerdict>, baseline: Record<string, TranscriptVerdict>): { regressions: Regression[]; deltas: Record<string, number> } {
	const regressions: Regression[] = [];
	const deltas: Record<string, number> = {};
	for (const [id, v] of Object.entries(now)) {
		const b = baseline[id];
		if (!b || v.skipped || b.skipped) continue;
		deltas[id] = v.good - b.good;
		for (const q of v.questions) {
			const was = b.questions.find((x) => x.n === q.n);
			if (was?.good === true && q.good === false) regressions.push({ scenario: id, n: q.n, question: q.question, was: was.evidence, now: q.evidence });
		}
	}
	return { regressions, deltas };
}
