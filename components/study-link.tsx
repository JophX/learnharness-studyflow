"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useStudyTimer, type StudyTarget } from "@/components/study-timer";
import { targetFor, useStudyflow } from "@/components/studyflow-panel";
import { sessionPath } from "@/components/study-session";
import { SidebarToggle } from "@/components/sidebar";
import { catchUpFromParams, catchUpTimerTarget, type CatchUp } from "@/src/core/catch-up";

/**
 * /study?course=<CODE>&task=<taskId>&block=<blockId>[&doc=<id>][&title=...]
 *
 * The way in from StudyFlow (a link in a block, a passport node or a phone
 * shortcut): find the work in today's StudyFlow plan, open its course folder
 * (or the named document) and start the study timer for it, so Finish credits
 * the right task and block in StudyFlow.
 */
export function StudyLink() {
	const params = useSearchParams();
	const router = useRouter();
	const timer = useStudyTimer();
	const sf = useStudyflow();
	const done = useRef(false);
	const [unknown, setUnknown] = useState<{ target: StudyTarget; to: string; code: string } | null>(null);
	const course = params.get("course") ?? "";
	const task = params.get("task") ?? "";
	const block = params.get("block") ?? "";
	const doc = params.get("doc") ?? "";
	const title = params.get("title") ?? "";
	const catchUp = params.get("purpose") === "catch-up";
	const [failed, setFailed] = useState<string | null>(null);
	// StudyFlow not answering must not leave this page "reading" for ever: after a while, say so and offer the way on.
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		if (catchUp || sf.data) return;
		const t = setTimeout(() => setSlow(true), 12_000);
		return () => clearTimeout(t);
	}, [catchUp, sf.data]);

	const resolved = useMemo(() => {
		const data = sf.data;
		if (!data) return null;
		const b = block ? data.blocks.find((x) => x.id === block) : undefined;
		const w = data.work.find((x) => x.taskId === (task || b?.taskId));
		// The plan's own course for the block or task wins: StudyFlow's passport links may carry a course id
		// that is not the code its calendar uses. The link's course is the fallback.
		const code = b?.course || w?.course || course || "";
		const folder = data.courseFolders[code] ?? b?.folder ?? w?.folder;
		const target = targetFor({ title: title || b?.title || w?.title || code || "Study", course: code, ...(folder ? { folder } : {}), ...((task || b?.taskId) ? { taskId: task || b!.taskId! } : {}), ...(block ? { id: block } : {}) }, w);
		// The link's document, else the one the work is about (matched by title on the server).
		const theDoc = doc || b?.doc?.id || w?.doc?.id || "";
		if (theDoc) target.doc = theDoc;
		const to = theDoc ? `/doc/${encodeURIComponent(theDoc)}` : folder ? `/folder/${folder}` : "/today";
		// StudyFlow answered and knows neither this work nor this course: a mistyped or stale link.
		const unknownCourse = !b && !w && data.ok && Boolean(code) && !data.courses.some((c) => c.toLowerCase() === code.toLowerCase()) && !data.courseFolders[code];
		return { target, to, found: Boolean(b || w), folder, unknownCourse, code };
	}, [sf.data, course, task, block, doc, title]);

	useEffect(() => {
		if (catchUp || !resolved || done.current) return;
		done.current = true;
		if (resolved.unknownCourse) { setUnknown({ target: resolved.target, to: resolved.to, code: resolved.code }); return; }
		const cur = timer.state?.target.studyflow;
		const same = cur && cur.taskId === resolved.target.studyflow?.taskId && cur.blockId === resolved.target.studyflow?.blockId;
		// A timer already running for other work is credited its minutes, then moves here: no question, nothing dropped.
		if (!same) timer.switchTo(resolved.target);
		void sessionPath(resolved.to, resolved.target, Boolean(resolved.target.doc)).then((to) => router.replace(to));
	}, [resolved, timer, router, catchUp]);

	// /study?purpose=catch-up&kind=<lecture|seminar|lab|exercise|block|reading|work|other>&item=<id>&itemTitle=..&itemDate=YYYY-MM-DD
	//   &course=..&minutes=<n>&block=..&next=<id>&nextTitle=..&nextDate=..   (the old lecture/lectureTitle/lectureDate still read)
	// Something missed and the minutes there are: the server finds or creates the course folder and opens (or resumes) the
	// catch-up session. The timer is that session's: the item is its label, the minutes its target, the chat its owner.
	useEffect(() => {
		if (!catchUp || done.current) return;
		done.current = true;
		const link: CatchUp | null = catchUpFromParams(params);
		if (!link) { setFailed("This catch-up link is incomplete (it lacks the course, the item or the minutes). Open Catch up in StudyFlow again and press Study on the item."); return; }
		void (async () => {
			try {
				const res = await fetch("/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purpose: "catch-up", title: `Catch-up: ${link.item.title}`, catchUp: link }) });
				const made = res.ok ? ((await res.json()) as { id?: unknown; folder?: unknown }) : null;
				if (typeof made?.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(made.id) || typeof made.folder !== "string") { setFailed("Could not open the catch-up session. Check that the study app is running and signed in to a model, then open the item from StudyFlow again."); return; }
				const target = catchUpTimerTarget({ id: made.id, folder: made.folder }, link);
				const to = `/chat/${made.id}`;
				if (timer.state?.target.chat === made.id) { router.replace(to); return; }
				timer.switchTo(target);
				router.replace(to);
			} catch {
				setFailed("Could not open the catch-up session. Check that the study app is running and signed in to a model, then open the item from StudyFlow again.");
			}
		})();
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [catchUp]);

	return (
		<div className="flex h-dvh flex-col" data-testid="study-link">
			<header className="lh-drag flex items-center gap-3 px-4 py-3">
				<SidebarToggle />
				<span className="text-xs uppercase tracking-wider text-muted-foreground">From StudyFlow</span>
			</header>
			<div className="mx-auto w-full max-w-[36rem] px-6 pt-16 font-prose">
				{failed ? (
					<div className="flex flex-col gap-4" data-testid="study-link-failed">
						<p>{failed}</p>
						<div className="flex gap-2"><button type="button" className="rounded border px-3 py-1 text-sm hover:bg-accent" onClick={() => router.replace("/today")}>Open Today&apos;s plan</button></div>
					</div>
				) : unknown ? (
					<div className="flex flex-col gap-4" data-testid="study-link-unknown">
						<p>StudyFlow has no course <b>{unknown.code}</b> and no such work today, so this link may be mistyped or old. Time studied from it would not reach StudyFlow.</p>
						<div className="flex gap-2">
							<button type="button" className="rounded bg-foreground px-3 py-1 text-sm text-background" onClick={() => router.replace("/today")}>Open Today&apos;s plan</button>
							<button type="button" className="rounded border px-3 py-1 text-sm hover:bg-accent" data-testid="study-link-anyway" onClick={() => { const { studyflow: _sf, ...local } = unknown.target; void _sf; timer.switchTo(local); router.replace(unknown.to); }}>Study anyway, here only</button>
						</div>
					</div>
				) : slow && !sf.data ? (
					<div className="flex flex-col gap-4" data-testid="study-link-slow">
						<p>StudyFlow did not answer, so this work cannot be matched to your plan or credited there. You can still study it here; the time just will not reach StudyFlow until it answers.</p>
						<div className="flex gap-2"><button type="button" className="rounded bg-foreground px-3 py-1 text-sm text-background" onClick={() => router.replace("/today")}>Open Today</button><button type="button" className="rounded border px-3 py-1 text-sm hover:bg-accent" onClick={() => void sf.reload(true)}>Try StudyFlow again</button></div>
					</div>
				) : (
					<p className="text-muted-foreground">{catchUp ? "Opening your catch-up…" : sf.data ? "Opening…" : "Reading today's plan from StudyFlow…"}</p>
				)}
			</div>
		</div>
	);
}
