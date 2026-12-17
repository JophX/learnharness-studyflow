"use client";

/**
 * SAVED (11 Nov, user feedback: "I don't have any buttons to check what is being saved"). One calm place that answers three questions:
 * what went to StudyFlow and did it arrive, what the app last read from StudyFlow, and what the tutor keeps about you. The sidebar
 * carries its state at all times (SavedMark), and Today and each course end with one line that leads here (SavedLine).
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon } from "lucide-react";
import { PageFrame } from "@/components/page-frame";
import { useServerEvent } from "@/components/server-events";
import { SkeletonRows } from "@/components/ui/states";
import { failAction } from "@/components/action-notice";
import { dedupedFetch } from "@/lib/dedupe-fetch";
import { cn } from "@/lib/utils";
import { savedSummary, type SavedUpdate, type SavedView as Saved } from "@/src/core/saved-view";
import { fmtDate, fmtTime } from "@/src/core/when";

/** What is saved, shared by the page, the sidebar mark and the foot lines (one request between them). */
export function useSaved() {
	const [data, setData] = useState<Saved | null>(null);
	const [failed, setFailed] = useState(false);
	const load = useCallback(async (fresh = false) => {
		try {
			const res = await dedupedFetch("/api/saved", { cache: "no-store", fresh });
			if (!res.ok) { setFailed(true); return; }
			setData((await res.json()) as Saved);
			setFailed(false);
		} catch (err) { console.error("reading what is saved failed:", err); setFailed(true); }
	}, []);
	useEffect(() => void load(), [load]);
	useServerEvent("chats-changed", () => void load(true));
	return { data, failed, reload: load };
}

/** "today 21:56", "yesterday 02:31", "9 Nov 23:24". */
export function sayWhen(iso: string, now: number = Date.now()): string {
	const t = Date.parse(iso);
	if (!Number.isFinite(t)) return "";
	const day = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
	const days = Math.round((day(now) - day(t)) / 86_400_000);
	const clock = fmtTime(t);
	return days === 0 ? `today ${clock}` : days === 1 ? `yesterday ${clock}` : `${fmtDate(t, { day: "numeric", month: "short" })} ${clock}`;
}

/** The state of one update: a check for saved, a hollow yellow ring for waiting, a coral dot for not saved. */
function State({ state, at }: { state: SavedUpdate["state"]; at: string }) {
	if (state === "saved") return <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm text-muted-foreground" data-state="saved"><CheckIcon className="size-3.5 text-foreground/70" />Saved {sayWhen(at)}</span>;
	if (state === "failed") return <span className="flex shrink-0 items-center gap-2 whitespace-nowrap text-sm text-know-shaky" data-state="failed"><i aria-hidden className="size-1.5 rounded-full bg-know-shaky" />Not saved</span>;
	return <span className="flex shrink-0 items-center gap-2 whitespace-nowrap text-sm text-primary" data-state="waiting"><i aria-hidden className="size-[7px] rounded-full ring-[1.5px] ring-inset ring-primary" />Waiting</span>;
}

function Section({ title, aside, note, children, testid }: { title: string; aside?: ReactNode; note?: string; children: ReactNode; testid: string }) {
	return (
		<section className="mt-11" aria-label={title} data-testid={testid}>
			<div className="lh-section-head">
				<h2 className="lh-label">{title}</h2>
				{aside && <span className="ml-auto text-sm text-muted-foreground">{aside}</span>}
			</div>
			{note && <p className="mb-2.5 max-w-[62ch] text-sm text-muted-foreground">{note}</p>}
			{children}
		</section>
	);
}

const quiet = "text-muted-foreground hover:text-foreground disabled:opacity-50";
const act = "text-foreground underline decoration-rule-strong underline-offset-[3px] hover:decoration-foreground disabled:opacity-50";

export function SavedView() {
	const router = useRouter();
	const { data, failed, reload } = useSaved();
	const [busy, setBusy] = useState<string | null>(null);
	const [all, setAll] = useState(false);

	/** Send what waits now, read StudyFlow again, or settle one update StudyFlow refused. All through the existing StudyFlow endpoint. */
	const run = async (what: string, call: () => Promise<Response>, doing: string) => {
		setBusy(what);
		let res: Response | null = null;
		try { res = await call(); } catch (err) { console.error(`${doing} failed:`, err); }
		if (!res || !res.ok) failAction(doing, res);
		await reload(true);
		setBusy(null);
	};
	const post = (body: Record<string, unknown>) => fetch("/api/studyflow", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

	const updates = data?.updates ?? [];
	const open = updates.filter((u) => u.state !== "saved");
	const done = updates.filter((u) => u.state === "saved");
	const shown = all ? done : done.slice(0, 4);
	const sum = savedSummary(updates);

	return (
		<PageFrame title="Saved" subtitle="What the app has kept, and where it went." testid="saved-view">
			{!data ? (failed ? <p className="lh-copy mt-10 text-muted-foreground" role="alert" data-testid="saved-failed">What is saved could not be read just now. <button type="button" className={act} onClick={() => void reload(true)}>Try again</button></p> : <SkeletonRows rows={5} className="mt-10" label="Reading what is saved" />) : (
				<>
					<Section testid="saved-sent" title="Sent to StudyFlow" note={!data.studyflow.connected ? "StudyFlow is not connected, so nothing is sent. Connect it in Settings." : "Study time and results go to StudyFlow by themselves. Anything that has not arrived is listed first and is sent again until it does."}
						aside={data.studyflow.connected && open.some((u) => u.state === "waiting") ? <button type="button" className={quiet} disabled={busy !== null} onClick={() => void run("send", () => post({}), "Sending to StudyFlow")} data-testid="saved-send-now">{busy === "send" ? "Sending" : "Send now"}</button> : undefined}>
						{updates.length === 0 ? <p className="lh-copy border-y py-3 text-muted-foreground" data-testid="saved-none">Nothing has been sent yet. The first study session you finish shows up here.</p> : (
							<>
								<p className="mb-2 flex items-center gap-2 text-base" data-testid="saved-summary" data-tone={sum.tone}>{sum.tone === "ok" && <CheckIcon className="size-4 text-foreground/70" />}{sum.line}</p>
								<ul className="lh-rows">
									{[...open, ...shown].map((u) => (
										<li key={`${u.queue}-${u.id}`} className="flex items-center gap-4 py-3" data-testid="saved-update" data-state={u.state}>
											<div className="min-w-0 flex-1">
												<span className="lh-copy block">{u.what}{u.course ? <span className="text-muted-foreground">, {u.course}</span> : null}</span>
												{u.state === "waiting" && <span className="block text-sm text-muted-foreground">StudyFlow has not answered yet. It is sent again by itself.</span>}
												{u.state === "failed" && (
													<span className="block text-sm text-muted-foreground">
														StudyFlow did not take this.
														{u.why && <details className="inline"><summary className="ml-1.5 inline cursor-pointer list-none underline decoration-rule-strong underline-offset-[3px] hover:text-foreground [&::-webkit-details-marker]:hidden">Why</summary><span className="mt-0.5 block">{u.why.replace(/[.\s]+$/, "")}.</span></details>}
													</span>
												)}
											</div>
											{u.state === "failed" && (
												<span className="flex shrink-0 gap-3.5 text-sm">
													<button type="button" className={act} disabled={busy !== null} onClick={() => void run(u.id, () => post({ retry: u.id, queue: u.queue }), "Sending it again")} data-testid="saved-retry">Try again</button>
													<button type="button" className={quiet} disabled={busy !== null} onClick={() => void run(u.id, () => post({ drop: u.id, queue: u.queue }), "Discarding it")} data-testid="saved-discard" title="Give this update up: it is not sent again">Discard</button>
												</span>
											)}
											<State state={u.state} at={u.at} />
										</li>
									))}
								</ul>
								{(done.length > 4 || data.moreSaved > 0) && !all && <button type="button" className="lh-quiet-link mt-2.5" onClick={() => setAll(true)} data-testid="saved-more">Show all {done.length + data.moreSaved} saved</button>}
								{all && data.moreSaved > 0 && <p className="mt-2.5 text-sm text-muted-foreground">{data.moreSaved} older ones are saved too.</p>}
							</>
						)}
					</Section>

					{data.studyflow.connected && (
						<Section testid="saved-read" title="Read from StudyFlow" note="Courses, exam dates, results and the plan come from StudyFlow. This is what the app last read."
							aside={<button type="button" className={quiet} disabled={busy !== null} onClick={() => void run("read", () => fetch("/api/studyflow?fresh=1", { cache: "no-store" }), "Reading StudyFlow")} data-testid="saved-read-again">{busy === "read" ? "Reading" : "Read again"}</button>}>
							{data.studyflow.notAnswering && <p className="mb-2 text-sm text-primary" data-testid="saved-not-answering">StudyFlow is not answering right now. This is what was last read.</p>}
							<ul className="lh-rows">
								<li className="flex items-center gap-4 py-3" data-testid="saved-read-plan">
									<div className="min-w-0 flex-1"><span className="lh-copy block">Today&apos;s plan</span><span className="block text-sm text-muted-foreground">{data.studyflow.readAt ? `${data.studyflow.blocks} planned ${data.studyflow.blocks === 1 ? "block" : "blocks"}, ${data.studyflow.tasks} open ${data.studyflow.tasks === 1 ? "task" : "tasks"}` : "Not read yet."}</span></div>
									{data.studyflow.readAt && <span className="shrink-0 text-sm text-muted-foreground">{sayWhen(data.studyflow.readAt)}</span>}
								</li>
								{data.courses.map((c) => (
									<li key={c.slug} data-testid="saved-read-course">
										<button type="button" onClick={() => router.push(`/folder/${c.slug}`)} className="flex w-full items-center gap-4 py-3 text-left hover:text-foreground">
											<div className="min-w-0 flex-1"><span className="lh-copy block">{c.name}</span><span className="block text-sm text-muted-foreground">{c.line}</span></div>
											{c.readAt && <span className="shrink-0 text-sm text-muted-foreground">{sayWhen(c.readAt)}</span>}
										</button>
									</li>
								))}
							</ul>
						</Section>
					)}

					<Section testid="saved-memory" title="What the tutor remembers about you" note="Notes kept on this computer and read before every chat."
						aside={<button type="button" className={quiet} onClick={() => router.push("/profile")} data-testid="saved-open-memory">{data.memory.noteCount > 0 ? `See and edit all ${data.memory.noteCount}` : "Add a note"}</button>}>
						{data.memory.notes.length === 0 ? <p className="lh-copy border-y py-3 text-muted-foreground">Nothing yet. As you study, short notes about what helps you are kept here.</p> : (
							<ul className="lh-rows">
								{data.memory.notes.map((n, i) => <li key={i} className="lh-copy py-2.5 text-[#bcc3bb]">{n}</li>)}
							</ul>
						)}
						{data.memory.learnedCount > 0 && <p className="mt-2.5 text-sm text-muted-foreground">Plus {data.memory.learnedCount} smaller things picked up from your chats.</p>}
					</Section>

					{data.material.length > 0 && (
						<Section testid="saved-material" title="Files you added" note="What was read in each course, what was skipped, and what now counts as known. The full list is on the course page.">
							<ul className="lh-rows">
								{data.material.map((m) => (
									<li key={m.slug} className="py-2.5">
										<button type="button" className="lh-copy block text-left" onClick={() => router.push(`/folder/${m.slug}`)}>{m.name}</button>
										<span className="block text-sm text-muted-foreground">{m.line} {m.next}</span>
									</li>
								))}
							</ul>
						</Section>
					)}

					<Section testid="saved-local" title="On this computer">
						<p className="lh-copy max-w-[62ch] text-[#bcc3bb]">{data.local.chats} {data.local.chats === 1 ? "chat" : "chats"}, {data.local.files} {data.local.files === 1 ? "file" : "files"} and your review schedule. Nothing leaves this computer except what is listed under Sent to StudyFlow.</p>
					</Section>
				</>
			)}
		</PageFrame>
	);
}

/** The sidebar's standing answer to "is it saved?": nothing when all is saved, else how many wait or failed. */
export function SavedMark() {
	const { data } = useSaved();
	if (!data) return null;
	const sum = savedSummary(data.updates);
	if (sum.tone === "ok") return null;
	return <span className={cn("ml-auto text-xs font-normal", sum.tone === "failed" ? "text-know-shaky" : "text-primary")} data-testid="saved-mark" data-tone={sum.tone}>{sum.short}</span>;
}

/** The last line of Today and of a course: what is saved, in a sentence, and the way to the page. `course`: only that course's updates (by its shown name). */
export function SavedLine({ course, className }: { course?: string; className?: string }) {
	const router = useRouter();
	const { data } = useSaved();
	if (!data || !data.studyflow.connected) return null;
	const mine = course ? data.updates.filter((u) => u.course === course) : data.updates;
	const sum = savedSummary(mine);
	const read = course ? data.courses.find((c) => c.name === course)?.readAt : data.studyflow.readAt;
	return (
		<p className={cn("flex items-center gap-2.5 border-t pt-4 text-sm text-muted-foreground", className)} data-testid="saved-line" data-tone={sum.tone}>
			{sum.tone === "ok" ? <CheckIcon className="size-4 shrink-0 text-foreground/70" /> : <i aria-hidden className={cn("size-[7px] shrink-0 rounded-full", sum.tone === "failed" ? "bg-know-shaky" : "ring-[1.5px] ring-inset ring-primary")} />}
			<span className="min-w-0">{sum.line}{read ? ` Read from StudyFlow ${sayWhen(read)}.` : ""}</span>
			<button type="button" onClick={() => router.push("/saved")} className="lh-quiet-link ml-auto shrink-0" data-testid="saved-line-open">See what is saved</button>
		</p>
	);
}
