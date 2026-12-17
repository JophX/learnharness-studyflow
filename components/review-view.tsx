"use client";

import { Button } from "@/components/ui/button";
import { ConceptName } from "@/components/concept-name";
import { fmtTime } from "@/src/core/when";
import { plainWhy } from "@/src/core/retention";
import { readableDocTitle } from "@/src/core/doc-title";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { HeadphonesIcon, SquareIcon } from "lucide-react";
import { useServerEvent } from "@/components/server-events";
import { PageFrame } from "@/components/page-frame";
import { StateDot, useAskTeacher } from "@/components/concept-panel";
import { ReadAloudButton, speechSynthesisAvailable, useReadAloud } from "@/components/read-aloud";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { answerCoverage, linkHeading, LINK_ROLE_LABEL, type ConceptRole, type ConceptSummary } from "@/src/core";
import { detectLang, primaryLang, splitForSpeech, stripForSpeech } from "@/lib/speech-text";
import { failAction } from "@/components/action-notice";

interface ReviewItem {
	name: string;
	state: ConceptSummary["state"];
	review?: ConceptSummary["review"];
	folders: string[];
	prompt: string;
	partner?: { other: string; role: string; how: string };
	definitions: { definition: string; docTitle: string }[];
	/** Why it is here, from the retention model. */
	why?: string;
	snippets: NonNullable<ConceptSummary["docs"]>;
	links: ConceptSummary["links"];
	examInDays?: number;
	/** The answer key to listen to, each part with its document's language. */
	spoken?: { text: string; lang?: string }[];
	/** The question in parts, each in its language: "Explain" in English, "återkoppling" in Swedish. */
	promptSpoken?: { text: string; lang: string }[];
	/** The ideas a good answer names: the free check shows which yours did. */
	ideas?: { name: string; aliases: string[] }[];
}
interface Queue {
	due: ReviewItem[];
	later: number;
	nextDue?: string;
	coming: ReviewItem[];
	fading: ReviewItem[];
	courses: { slug: string; title: string; planned?: boolean }[];
	exams: { slug: string; title: string; examDate: string; days: number }[];
	/** Set when the review is one document's ideas (from the reader's Review). */
	doc?: { id: string; title: string; folder: string; textPath: string };
	/** Grades given today, all reviews: kept over a reload. */
	today?: number;
}

const GRADES: { grade: 1 | 2 | 3 | 4; label: string; hint: string }[] = [
	{ grade: 1, label: "Again", hint: "I could not say it" },
	{ grade: 2, label: "Hard", hint: "Got there, with gaps" },
	{ grade: 3, label: "Good", hint: "Said it, with its link" },
	{ grade: 4, label: "Easy", hint: "Without thinking" },
];

/** Listen mode: question, a pause to answer out loud, the answer from your documents, then your grade. */
type ListenPhase = "off" | "question" | "think" | "answer-wait" | "answer" | "grade" | "next";
const THINK_KEY = "lh.listen.think";
const RECORD_KEY = "lh.listen.record";

/** Neighbouring parts in the same language read as one (fewer voice calls): "Explain", "eigenvalue", "in your own words" are one English part. */
function mergeParts(parts: { text: string; lang: string }[]): { text: string; lang: string }[] {
	const out: { text: string; lang: string }[] = [];
	for (const p of parts) {
		const last = out[out.length - 1];
		if (last && last.lang === p.lang) last.text = `${last.text} ${p.text}`;
		else out.push({ ...p });
	}
	return out;
}

/** "a", "a and b", "a, b and c". */
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const THINK_CHOICES = [5, 10, 20, 30];

/**
 * Review: recall a concept and how it meets another one, then check against your
 * own documents. FSRS schedules the next time. Explaining out loud (dictation)
 * counts as much as typing; nothing grades the answer but you.
 */
export function ReviewView() {
	const router = useRouter();
	const params = useSearchParams();
	const folder = params.get("folder") ?? "";
	const docId = params.get("doc") ?? "";
	const [queue, setQueue] = useState<Queue | null>(null);
	const [knowCourse, setKnowCourse] = useState("");
	const [shown, setShown] = useState(false);
	const [answer, setAnswer] = useState("");
	const [done, setDone] = useState(0);
	const load = useCallback(async () => {
		const q = new URLSearchParams({ ...(folder ? { folder } : {}), ...(docId ? { doc: docId } : {}) }).toString();
		const res = await fetch(`/api/review${q ? `?${q}` : ""}`, { cache: "no-store" });
		if (res.ok) setQueue((await res.json()) as Queue);
	}, [folder, docId]);
	useEffect(() => void load(), [load]);
	useServerEvent("chats-changed", () => { if (!shown) void load(); });
	const dictation = useDictation({ append: (t) => setAnswer((a) => joinDictation(a, t)) });
	const teacher = useAskTeacher();

	const current = queue?.due[0];
	const [grading, setGrading] = useState(false);
	const grade = useCallback(async (g: 1 | 2 | 3 | 4) => {
		if (!current || grading) return;
		setGrading(true);
		try {
			let res: Response | null = null;
			try { res = await fetch("/api/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: current.name, grade: g }) }); } catch (err) { console.error("grade failed:", err); }
			if (!res || !res.ok) { failAction("Saving your grade", res); return; } // the card stays so the grade can be given again
			setShown(false);
			setAnswer("");
			setDone((d) => d + 1);
			await load();
		} finally {
			setGrading(false);
		}
	}, [current, grading, load]);

	// ─── Listen mode: hands-free review, for a walk or the bus ───
	// The question is read, you answer out loud in the pause, the answer is read from your own documents
	// (each part in its document's voice, Swedish in Swedish), then you grade it: 1-4, the buttons, or the
	// headphone buttons (next = Good, back = Again). Free: the voices are the PC's or the browser's.
	const reader = useReadAloud();
	const [phase, setPhase] = useState<ListenPhase>("off");
	const [think, setThink] = useState(10);
	const [left, setLeft] = useState(0);
	const phaseRef = useRef<ListenPhase>("off");
	phaseRef.current = phase;
	/** Record the spoken answer in the pause (local Whisper or the browser), so the free check can hear it. */
	const [record, setRecord] = useState(false);
	const answerRef = useRef("");
	answerRef.current = answer;
	useEffect(() => {
		const saved = Number(typeof window !== "undefined" ? window.localStorage.getItem(THINK_KEY) : NaN);
		if (THINK_CHOICES.includes(saved)) setThink(saved);
		if (typeof window !== "undefined" && window.localStorage.getItem(RECORD_KEY) === "1") setRecord(true);
	}, []);
	const dictationRef = useRef(dictation);
	dictationRef.current = dictation;
	/** End the pause: stop recording (its words land in the answer box), then show and read the answer. */
	const endPause = useCallback(async () => {
		if (phaseRef.current !== "think" && phaseRef.current !== "question") return;
		setPhase("answer-wait" as ListenPhase);
		if (dictationRef.current.active) await dictationRef.current.finish();
		setShown(true);
		setPhase("answer");
	}, []);
	/** Read parts one after another, each in its own voice, then call done (unless Listen left that phase). */
	const speakParts = useCallback((parts: { text: string; lang?: string }[], during: ListenPhase, done: () => void) => {
		const next = (i: number) => {
			if (phaseRef.current !== during) return;
			if (i >= parts.length) return done();
			const part = parts[i]!;
			reader.speak([{ id: `${during}${i}`, text: part.text }], { ...(part.lang ? { lang: part.lang } : {}), onDone: () => next(i + 1) });
		};
		next(0);
	}, [reader.speak]);
	const ask = useCallback((item: ReviewItem) => {
		setShown(false);
		setPhase("question");
		phaseRef.current = "question";
		const parts = item.promptSpoken?.length ? mergeParts(item.promptSpoken) : [{ text: item.prompt, lang: "en" }];
		speakParts(parts, "question", () => setPhase("think"));
	}, [speakParts]);
	const speakAnswer = useCallback((item: ReviewItem) => {
		const parts: { text: string; lang?: string }[] = item.spoken?.length ? item.spoken : item.snippets.slice(0, 1).map((x) => ({ text: x.snippet }));
		const next = (i: number) => {
			if (phaseRef.current !== "answer") return;
			if (i >= parts.length) {
				// The free check, said out loud: which of the key ideas your answer named.
				const cov = answerCoverage(answerRef.current, item.ideas ?? []);
				const heard = answerRef.current.trim() && (item.ideas ?? []).length ? `${cov.named.length ? `You named ${list(cov.named)}.` : "Your answer named none of its key ideas."}${cov.missing.length ? ` Not in your answer: ${list(cov.missing.slice(0, 3))}.` : ""} ` : "";
				reader.speak([{ id: "cue", text: `${heard}Grade it.` }], { lang: "en", onDone: () => { if (phaseRef.current === "answer") setPhase("grade"); } });
				return;
			}
			const part = parts[i]!;
			reader.speak([{ id: `a${i}`, text: part.text }], { ...(part.lang ? { lang: part.lang } : {}), onDone: () => next(i + 1) });
		};
		next(0);
	}, [reader.speak]);
	// The pause: count down, then show and read the answer.
	useEffect(() => {
		if (phase !== "think" || !current) return;
		setLeft(think);
		if (record && !dictationRef.current.active) dictationRef.current.toggle();
		const started = Date.now();
		const t = window.setInterval(() => {
			const rest = think - Math.floor((Date.now() - started) / 1000);
			setLeft(Math.max(0, rest));
			if (rest <= 0) {
				window.clearInterval(t);
				void endPause();
			}
		}, 250);
		return () => window.clearInterval(t);
	}, [phase, think, current?.name]);
	useEffect(() => { if (phase === "answer" && current) speakAnswer(current); }, [phase]);
	// After a grade, the next card (or the end).
	useEffect(() => {
		if (phase !== "next" || !queue) return;
		if (current) ask(current);
		else {
			setPhase("off");
			reader.speak([{ id: "end", text: done ? `That was all. ${done} reviewed.` : "Nothing is due." }], { lang: "en" });
		}
	}, [phase, queue, current, ask, done]);
	const startListen = useCallback(() => { if (current) ask(current); }, [current, ask]);
	// Ahead of time: the local voice makes the answer during the pause, and the next card's question while
	// you grade, so neither waits (the server keeps the audio; the same text is the same request).
	const warmed = useRef(new Set<string>());
	const warm = useCallback((parts: { text: string; lang?: string }[]) => {
		for (const part of parts) {
			const lang = primaryLang(part.lang ?? detectLang(part.text));
			if (!(reader.voiceFor(lang) as { local?: boolean } | null)?.local) continue;
			for (const text of splitForSpeech(stripForSpeech(part.text))) {
				const key = `${lang}|${text}`;
				if (warmed.current.has(key)) continue;
				warmed.current.add(key);
				void fetch("/api/voice/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, lang, rate: 1 }) }).then((r) => r.arrayBuffer()).catch(() => {}); // best-effort: warm-up only: the card speaks the same text on demand and reports a failure there
			}
		}
	}, [reader.voiceFor]);
	useEffect(() => {
		if (phase === "think" && current) warm(current.spoken?.length ? current.spoken : []);
		if ((phase === "grade" || phase === "answer") && queue?.due[1]) {
			const next = queue.due[1];
			warm([...(next.promptSpoken?.length ? mergeParts(next.promptSpoken) : [{ text: next.prompt, lang: "en" }]), ...(next.spoken ?? [])]);
		}
	}, [phase, current?.name, warm]);
	// Opened as /review?listen=1 (Today's Listen): start once the cards are in. The click that brought you
	// here counts for the browser's autoplay rule, as this is the same page.
	const autoListen = useRef(params.get("listen") === "1");
	useEffect(() => {
		if (!autoListen.current || !current || phase !== "off" || !speechSynthesisAvailable() || !reader.ready) return;
		autoListen.current = false;
		startListen();
	}, [current, phase, startListen, reader.ready]);
	const stopListen = useCallback(() => { setPhase("off"); reader.stop(); if (dictationRef.current.active) dictationRef.current.cancel(); }, [reader.stop]);
	const skipPause = useCallback(() => {
		if (phaseRef.current === "question" || phaseRef.current === "think") { reader.stop(); void endPause(); }
	}, [reader.stop, endPause]);
	const listenGrade = useCallback(async (g: 1 | 2 | 3 | 4) => {
		reader.stop();
		const listening = phaseRef.current !== "off";
		await grade(g);
		if (listening) setPhase("next");
	}, [grade, reader.stop]);
	// The headphone buttons, while listening.
	useEffect(() => {
		if (phase === "off" || typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
		const ms = navigator.mediaSession;
		try {
			if (current && typeof MediaMetadata !== "undefined") ms.metadata = new MediaMetadata({ title: current.name, artist: current.folders.join(", ") || "Review", album: "Listen" });
			ms.setActionHandler("nexttrack", () => { if (phaseRef.current === "grade" || phaseRef.current === "answer") void listenGrade(3); else skipPause(); });
			ms.setActionHandler("previoustrack", () => { if (phaseRef.current === "grade" || phaseRef.current === "answer") void listenGrade(1); });
			ms.setActionHandler("pause", () => stopListen()); // (headset keys are optional: a browser without them throws below and the on-screen buttons still work)
		} catch {}
		return () => { try { for (const a of ["nexttrack", "previoustrack", "pause"] as const) ms.setActionHandler(a, null); } catch {} /* cleanup of the optional headset keys */ };
	}, [phase, current, listenGrade, skipPause, stopListen]);
	useEffect(() => () => { phaseRef.current = "off"; }, []);

	// Showing the answer leaves the answer box, so 1-4 grade instead of typing into it.
	const reveal = useCallback(() => {
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		setShown(true);
	}, []);
	// A card graded Again comes back in a minute or so: load it then, rather than leave "Nothing due".
	useEffect(() => {
		if (!queue || queue.due.length || !queue.nextDue) return;
		const wait = new Date(queue.nextDue).getTime() - Date.now();
		if (wait > 60 * 60_000) return;
		const t = setTimeout(() => void load(), Math.max(1000, wait + 500));
		return () => clearTimeout(t);
	}, [queue, load]);

	// Keyboard: Ctrl+Enter (or Space outside the answer box) shows the answer; 1-4 grade once it is shown.
	useEffect(() => {
		if (!current) return;
		const onKey = (e: KeyboardEvent) => {
			const typing = e.target instanceof HTMLElement && (e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT" || e.target.isContentEditable);
			if (!shown && ((e.key === "Enter" && (e.ctrlKey || e.metaKey)) || (e.key === " " && !typing))) {
				e.preventDefault();
				if (phaseRef.current !== "off") skipPause();
				else reveal();
				return;
			}
			if (shown && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && ["1", "2", "3", "4"].includes(e.key)) {
				e.preventDefault();
				void listenGrade(Number(e.key) as 1 | 2 | 3 | 4);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [current, shown, listenGrade, reveal, skipPause]);
	const choose = async (name: string, choice: "keep" | "fade") => {
		let res: Response | null = null;
		try { res = await fetch("/api/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, [choice]: true }) }); } catch (err) { console.error("review choice failed:", err); }
		if (!res || !res.ok) failAction("Saving that choice", res);
		await load();
	};

	const quietBtn = "lh-quiet inline-flex items-center gap-1.5 disabled:opacity-50";
	const dueNow = queue?.due.length ?? 0;
	const doneToday = queue?.today ?? done;
	const lede = queue ? `${queue.doc ? `${queue.doc.title}. ` : ""}${dueNow ? `${dueNow} due, ${doneToday ? `${doneToday} done today` : "none done yet today"}.` : doneToday ? `${doneToday} done today.` : ""}` : "";
	const why = current ? plainWhy(current.why) : "";
	const where = current ? [current.folders.join(", "), current.review?.lastGrade === 1 ? "missed last time" : ""].filter(Boolean) : [];
	return (
		<PageFrame title="Review" subtitle={<>{lede}{queue?.doc && <button type="button" onClick={() => router.push(`/doc/${queue.doc!.id}`)} className="lh-quiet-link ml-3" data-testid="review-back-doc">Back to the document</button>}</>} testid="review-view" actions={current && speechSynthesisAvailable() && (
					<div className="flex items-center gap-5">
						{phase === "off" ? (
							<>
								<label className={quietBtn} title="Seconds to answer out loud before the answer is read">
									Pause
									<select value={think} onChange={(e) => { const v = Number(e.target.value); setThink(v); window.localStorage.setItem(THINK_KEY, String(v)); }} className="cursor-pointer bg-transparent text-inherit outline-none" data-testid="review-think">
										{THINK_CHOICES.map((n) => <option key={n} value={n}>{n} s</option>)}
									</select>
								</label>
								<button type="button" aria-pressed={record} onClick={() => { const v = !record; setRecord(v); window.localStorage.setItem(RECORD_KEY, v ? "1" : "0"); }} className={`${quietBtn} ${record ? "!text-foreground" : ""}`} title="Record your spoken answer in the pause, so the check below can hear what you named" data-testid="review-listen-record">
									{record && <i aria-hidden className="size-[7px] rounded-full bg-primary" />}Record my answer
								</button>
								<button type="button" onClick={startListen} className={quietBtn} title="Hands-free: hear the question, answer out loud, hear the answer, grade it" data-testid="review-listen">
									<HeadphonesIcon className="size-4" />Listen
								</button>
							</>
						) : (
							<button type="button" onClick={stopListen} className={quietBtn} data-testid="review-listen-stop">
								<SquareIcon className="size-3" />Stop listening
							</button>
						)}
					</div>
				)}>
				<div className="flex flex-col gap-6">
					{!queue ? <p className="text-muted-foreground">Loading…</p> : current ? (
						<section className="flex flex-col" data-testid="review-card" data-concept={current.name}>
							<p className="flex items-center gap-2.5 text-[14.5px] text-muted-foreground">
								<StateDot state={current.state} />
								<span data-testid="review-why">{where.join(", ")}{where.length && why ? ", " : ""}{where.length && why ? why.charAt(0).toLowerCase() + why.slice(1) : why}{!where.length && !why ? "Your ideas" : ""}</span>
							</p>
							{phase !== "off" && (
								<p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground" data-testid="review-listen-phase" data-phase={phase} aria-live="polite">
									<HeadphonesIcon className="size-3.5" />
									{phase === "question" ? "Listen to the question…" : phase === "think" ? <>Answer out loud, the answer comes in {left} s <button type="button" onClick={skipPause} className="lh-act ml-1">Now</button></> : phase === "answer" || phase === "answer-wait" ? "The answer, from your documents…" : phase === "grade" ? "How did it go? Press 1 to 4, or on headphones: next is Good, back is Again." : "Next…"}
								</p>
							)}
							<div className="mt-2 flex items-start gap-3">
								<h2 className="lh-question flex-1">{current.prompt}</h2>
								<ReadAloudButton chunks={[{ id: "q", text: current.prompt }]} lang="en" label="Listen" />
							</div>
							<div className="lh-box mt-5 flex min-h-[112px] flex-col px-[18px] py-3.5">
								<textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} placeholder="Say it in your own words first, then show the answer." className="w-full flex-1 resize-none bg-transparent font-prose text-[17px] leading-snug outline-none placeholder:text-muted-foreground" data-testid="review-answer" />
								<div className="pt-2.5"><DictationBar dictation={dictation} /></div>
							</div>
							{!shown ? (
								<div className="mt-[18px] flex items-center gap-4">
									<Button type="button" onClick={reveal} variant="default" className="h-[42px] rounded-[10px] px-[18px] text-[15px]" data-testid="review-show">Show the answer <span className="ml-1 text-[12.5px] font-normal opacity-60">Ctrl+Enter</span></Button>
								</div>
							) : (
								<>
									<div className="lh-note mt-6 flex flex-col gap-3.5" data-testid="review-answer-key">
										{(current.spoken?.length ?? 0) > 0 && <ReadAloudButton chunks={(current.spoken ?? []).map((p, i) => ({ id: `a${i}`, text: p.text }))} lang="auto" label="Listen" />}
										{current.definitions.slice(0, 2).map((d) => <p key={d.definition} className="text-[16.5px] leading-relaxed">{d.definition} <span className="block text-[13.5px] text-muted-foreground">{d.docTitle}</span></p>)}
										{current.snippets.map((s) => (
											<button key={`${s.doc}#${s.section}`} type="button" onClick={() => router.push(`/doc/${s.doc}?s=${s.section}&c=${encodeURIComponent(current.name)}`)} className="text-left">
												<span className="block text-[16.5px] leading-relaxed">{s.snippet}</span>
												<span className="block text-[13.5px] text-muted-foreground">{s.folderTitle}, {readableDocTitle(s.docTitle)}{s.page ? `, page ${s.page}` : ""}</span>
											</button>
										))}
										{current.partner && <p className="text-[16.5px] leading-relaxed"><span className="block text-[13.5px] text-muted-foreground">{LINK_ROLE_LABEL[current.partner.role as ConceptRole] ?? current.partner.role}: {current.partner.other}</span>{current.partner.how}</p>}
										{current.links.filter((l) => l.other !== current.partner?.other).slice(0, 4).map((l) => (
											<p key={l.other + l.role} className="text-[15px] text-muted-foreground">{linkHeading(l)} {l.other}: {l.how}</p>
										))}
									</div>
									{answer.trim() && (current.ideas ?? []).length > 0 && (() => {
										const cov = answerCoverage(answer, current.ideas ?? []);
										return (
											<div className="mt-5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[15px]" data-testid="review-coverage">
												<span className="text-muted-foreground">Your answer names</span>
												{cov.named.length ? cov.named.map((n) => <span key={n} className="underline decoration-primary decoration-2 underline-offset-4" data-testid="review-named">{n}</span>) : <span className="text-muted-foreground">none of its key ideas</span>}
												{cov.missing.length > 0 && <><span className="text-muted-foreground">and not yet</span>{cov.missing.map((n) => <span key={n} className="text-muted-foreground" data-testid="review-missing">{n}</span>)}</>}
												<button type="button" disabled={teacher.busy} onClick={() => void teacher.ask({ title: `Check my recall answer. The question was: ${current.prompt}\n\nMy answer: ${answer.trim()}\n\nWhat my own documents say:\n${(current.spoken ?? []).map((p) => `- ${p.text}`).join("\n")}\n\nSay in a few sentences what is right, what is missing and what is wrong, tie it to my other courses where it helps, then ask me one follow-up question.`, displayTitle: `Check: ${current.name}` })} className="lh-act ml-auto disabled:opacity-50" data-testid="review-check-claude">Check my answer</button>
											</div>
										);
									})()}
									<div className="mt-[22px] grid grid-cols-4 gap-2.5" data-testid="review-grades">
										{GRADES.map((g) => (
											<button key={g.grade} type="button" disabled={grading} onClick={() => void listenGrade(g.grade)} className="rounded-xl border border-input px-3.5 py-2.5 text-left hover:bg-accent disabled:opacity-50" data-testid={`review-grade-${g.grade}`}>
												<span className="flex items-baseline justify-between text-[15px] font-semibold">{g.label}<i className="text-[13px] font-normal not-italic text-muted-foreground">{g.grade}</i></span>
												<span className="mt-px block text-[13px] text-muted-foreground">{g.hint}</span>
											</button>
										))}
									</div>
								</>
							)}
						</section>
					) : (
						<section>
							<h2 className="lh-question">Nothing due{done ? `, ${done} reviewed` : ""}.</h2>
							{queue.doc && !queue.later && (
								<div className="mt-3 flex flex-col gap-3" data-testid="review-doc-study">
									<p className="text-[15px] text-muted-foreground">You have not shown you know the ideas of “{queue.doc.title}” yet. That is studying, not review: reviewing starts by itself once you have explained or answered them.</p>
									<div className="flex flex-wrap items-center gap-5">
										<Button type="button" disabled={teacher.busy} onClick={() => void teacher.ask({ title: `Teach me my document "${queue.doc!.title}". Its full text is at ${queue.doc!.textPath}: read it first. Go through what it teaches in order, ask me to explain each idea in my own words, and follow what I say.`, displayTitle: `Study: ${queue.doc!.title}`, folder: queue.doc!.folder })} variant="default" data-testid="review-doc-teach">Teach me this document</Button>
										<button type="button" onClick={() => router.push(`/folder/${queue.doc!.folder}`)} className="lh-act">What do you already know?</button>
									</div>
								</div>
							)}
							<p className="mt-3 max-w-[60ch] text-[15.5px] text-muted-foreground" data-testid="review-later">
								{queue.doc && !queue.later ? null : queue.later ? `${queue.later} idea${queue.later === 1 ? "" : "s"} you know will come back here before you would forget ${queue.later === 1 ? "it" : "them"}.` : "What you show you know will appear here before you would forget it. Nothing to add by hand: explain things in a lesson or answer a question, and the ideas you hold are kept fresh for you."}
								{queue.nextDue && new Date(queue.nextDue).getTime() - Date.now() < 60 * 60_000 && ` The next one is back at ${fmtTime(new Date(queue.nextDue).getTime())}; this page shows it then.`}
							</p>
							{!queue.later && !queue.doc && queue.courses.some((c) => c.planned) && (
								<div className="mt-4 flex flex-wrap items-center gap-4" data-testid="review-start-course">
									<select value={knowCourse || queue.courses.find((c) => c.planned)?.slug || ""} onChange={(e) => setKnowCourse(e.target.value)} aria-label="Course" className="h-[34px] rounded-lg border border-input bg-card px-2.5 text-[14px]" data-testid="review-start-pick">
										{queue.courses.filter((c) => c.planned).map((c) => <option key={c.slug} value={c.slug}>{c.title}</option>)}
									</select>
									<button type="button" onClick={() => router.push(`/folder/${knowCourse || queue.courses.find((c) => c.planned)?.slug || ""}`)} className="lh-act" data-testid="review-start-go">Open the course</button>
								</div>
							)}
							{!queue.later && !queue.doc && !queue.courses.some((c) => c.planned) && (
								<button type="button" onClick={() => router.push("/today")} className="lh-act mt-4">Add your course files</button>
							)}
						</section>
					)}
					{queue && queue.coming.length > 0 && (
						<section className="mt-6" data-testid="review-coming">
							<div className="lh-section-head"><h2 className="lh-label">Coming up</h2></div>
							<ul className="lh-rows">
								{queue.coming.map((s) => (
									<li key={s.name} className="lh-row items-start" data-testid="review-coming-item">
										<span className="pt-[7px]"><StateDot state={s.state} /></span>
										<div className="min-w-0 flex-1">
											<button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(s.name)}`)} className="lh-copy block max-w-full break-words text-left hover:underline hover:decoration-rule-strong hover:underline-offset-[3px]"><ConceptName name={s.name} /></button>
											<span className="lh-sub">{[s.folders.join(", "), plainWhy(s.why)].filter(Boolean).join(". ").replace(/\.\./g, ".")}</span>
										</div>
									</li>
								))}
							</ul>
						</section>
					)}
					{queue && queue.fading.length > 0 && (
						<section className="mt-6" data-testid="review-fading">
							<div className="lh-section-head"><h2 className="lh-label">Fading, no longer needed</h2></div>
							<p className="lh-sub mb-2">You are forgetting these and nothing coming up uses them. Keep one fresh, or let it fade to a summary (it stays on your map).</p>
							<ul className="lh-rows">
								{queue.fading.map((s) => (
									<li key={s.name} className="lh-row" data-testid="review-fading-item">
										<StateDot state={s.state} />
										<div className="min-w-0 flex-1">
											<button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(s.name)}`)} className="lh-copy block max-w-full break-words text-left hover:underline hover:decoration-rule-strong hover:underline-offset-[3px]"><ConceptName name={s.name} /></button>
											<span className="lh-sub truncate">{s.folders.join(", ")}</span>
										</div>
										<span className="flex shrink-0 items-center gap-5 text-[14px]">
											<button type="button" onClick={() => void choose(s.name, "keep")} className="lh-act" data-testid="review-keep">Keep it</button>
											<button type="button" onClick={() => void choose(s.name, "fade")} className="lh-quiet" data-testid="review-fade">Let it fade</button>
										</span>
									</li>
								))}
							</ul>
						</section>
					)}
				</div>
		</PageFrame>
	);
}
