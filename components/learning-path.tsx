"use client";

import { ConceptName } from "@/components/concept-name";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeftRightIcon, BookOpenTextIcon, CheckIcon, ChevronDownIcon, GraduationCapIcon, RouteIcon } from "lucide-react";
import { useServerEvent } from "@/components/server-events";
import { SidebarToggle } from "@/components/sidebar";
import { SessionStarter } from "@/components/start-session";
import { StateDot, STATE_WORD, useAskTeacher } from "@/components/concept-panel";
import { cn } from "@/lib/utils";
import { holds, type ConceptDocRef, type ConceptSummary } from "@/src/core";

interface PathStep {
	name: string;
	state: ConceptSummary["state"];
	courses: string[];
	folders: string[];
	fromOtherCourse: boolean;
	why: { for: string; how: string; source: string; evidence?: "statistical" | "suggested" } | null;
	read: ConceptDocRef | null;
	alsoCalled: string[];
	heldAs?: string;
	definition: string | null;
	review?: ConceptSummary["review"];
}
export interface LearningPath { target: string; targetCourses: string[]; targetFolders: string[]; steps: PathStep[]; held: number; courses: string[] }

/** One opening message that walks the whole path, starting from what is not held yet. */
export function pathLesson(p: LearningPath): string {
	const todo = p.steps.filter((s) => !holds(s) && !s.heldAs);
	const held = p.steps.filter((s) => holds(s) || s.heldAs).map((s) => s.name);
	const lines = todo.map((s, i) => `${i + 1}. ${s.name}${s.courses.length ? ` (${s.courses.join(", ")})` : ""}${s.read ? `: read in "${s.read.docTitle}"${s.read.page ? ` p. ${s.read.page}` : ""}` : ""}${s.alsoCalled.length ? `; also called ${s.alsoCalled.join(", ")}` : ""}`);
	return [
		`Take me along the path to "${p.target}", one step at a time, from my own course material.`,
		lines.length ? `The steps, in order:\n${lines.join("\n")}` : "",
		held.length ? `I already hold: ${held.join(", ")}. Check them briefly, do not reteach them.` : "",
		"For each step: what it is, why the next step needs it, one question for me. Tie each step to my other courses where it fits.",
	].filter(Boolean).join("\n\n");
}

/**
 * /path/<concept>: everything a concept needs, in study order, across courses.
 * Each step says why it is on the path, where in your own documents to read it,
 * and how well you hold it; held steps fold away.
 */
export function LearningPathView({ name }: { name: string }) {
	const router = useRouter();
	const [path, setPath] = useState<LearningPath | null>(null);
	const [missing, setMissing] = useState(false);
	const [showHeld, setShowHeld] = useState(false);
	const { ask, busy } = useAskTeacher();
	const load = useCallback(async () => {
		const res = await fetch(`/api/path/${encodeURIComponent(name)}`, { cache: "no-store" });
		if (res.status === 404) { setMissing(true); return; }
		if (res.ok) { setMissing(false); setPath((await res.json()) as LearningPath); }
	}, [name]);
	useEffect(() => void load(), [load]);
	useServerEvent("chats-changed", () => void load());

	const isHeld = (s: PathStep) => holds(s) || Boolean(s.heldAs);
	const visible = useMemo(() => (path ? path.steps.filter((s) => showHeld || !isHeld(s) || s.name === path.target) : []), [path, showHeld]);

	if (missing) {
		return (
			<div className="flex h-dvh flex-col">
				<header className="lh-drag flex items-center gap-3 px-4 py-3"><SidebarToggle /><span className="text-sm text-muted-foreground">Learning path</span></header>
				<div className="mx-auto max-w-[40rem] px-6 pt-12 font-prose" data-testid="path-missing">
					<p>“{name}” is not in your library yet.</p>
					<p className="mt-2 text-sm text-muted-foreground">Add documents that teach it to a folder, or start with the teacher now; what you learn joins the same map as your documents.</p>
					<button type="button" onClick={() => void new SessionStarter().start({ title: name }, fetch).then((href) => router.push(href))} className="mt-4 rounded-md bg-foreground px-3 py-1.5 text-sm text-background" data-testid="path-teach">Teach me “{name}” now</button>
				</div>
			</div>
		);
	}
	if (!path) return <div className="p-8 text-sm text-muted-foreground">Finding the way…</div>;
	const todo = path.steps.filter((s) => !isHeld(s)).length;

	return (
		<div className="flex h-dvh flex-col" data-testid="learning-path">
			<header className="lh-drag flex items-center gap-3 px-4 py-3">
				<SidebarToggle />
				<span className="text-sm text-muted-foreground">Learning path</span>
			</header>
			<div className="flex-1 overflow-y-auto">
				<div className="mx-auto w-full max-w-[44rem] px-6 pb-20">
					<h1 className="lh-title">
						To understand <button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(path.target)}`)} className="hover:underline">{path.target}</button>
					</h1>
					<p className="mt-2 text-sm text-muted-foreground" data-testid="path-summary">
						{path.steps.length === 1 ? "Nothing in your library is marked as needed first." : `${path.steps.length - 1} idea${path.steps.length === 2 ? "" : "s"} first, from ${path.courses.join(", ") || "your documents"}.`} {path.held > 0 && `You already hold ${path.held}.`}
					</p>
					<div className="mt-4 flex flex-wrap gap-2">
						<button type="button" disabled={busy || todo === 0} onClick={() => void ask({ title: pathLesson(path), displayTitle: `Path: ${path.target}`, ...(path.targetFolders[0] ? { folder: path.targetFolders[0] } : {}) })} className="flex h-[42px] items-center gap-1.5 rounded-[10px] bg-primary px-[18px] text-[15px] font-medium text-primary-foreground disabled:opacity-50" data-testid="path-study">
							<RouteIcon className="size-4" /> Study the path with the teacher
						</button>
						{path.held > 0 && (
							<button type="button" onClick={() => setShowHeld((v) => !v)} className="flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm hover:bg-accent" data-testid="path-toggle-held">
								<ChevronDownIcon className={cn("size-4 transition-transform", showHeld && "rotate-180")} /> {showHeld ? "Hide" : "Show"} what you hold
							</button>
						)}
					</div>

					<ol className="relative mt-8 border-l border-border pl-6" data-testid="path-steps">
						{visible.map((s) => {
							const n = path.steps.indexOf(s) + 1;
							const target = s.name === path.target;
							return (
								<li key={s.name} className={cn("relative pb-8", isHeld(s) && !target && "opacity-70")} data-testid="path-step">
									<span className={cn("absolute -left-[2.06rem] top-0.5 flex size-5 items-center justify-center rounded-full border bg-background text-xs tabular-nums", isHeld(s) && "border-emerald-500/60 text-emerald-600")}>
										{isHeld(s) ? <CheckIcon className="size-3" /> : n}
									</span>
									<div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
										<button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(s.name)}`)} className={cn("font-prose text-lg hover:underline", target && "font-semibold")}><ConceptName name={s.name} /></button>
										<StateDot state={s.state} className="translate-y-[-2px]" />
										<span className="text-xs text-muted-foreground">{s.heldAs ? `held as ${s.heldAs}` : STATE_WORD[s.state]}</span>
										{s.fromOtherCourse && <span className="rounded-full border px-1.5 text-xs uppercase tracking-wider text-muted-foreground" data-testid="path-bridge">from {s.courses[0]}</span>}
									</div>
									{s.courses.length > 0 && !s.fromOtherCourse && <p className="text-xs text-muted-foreground">{s.courses.join(" · ")}</p>}
									{s.definition && <p className="mt-1 font-prose text-[0.95rem] leading-relaxed">{s.definition}</p>}
									{s.alsoCalled.length > 0 && <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><ArrowLeftRightIcon className="size-3" /> also called {s.alsoCalled.join(", ")}</p>}
									{s.why && (
										<p className="mt-1 text-xs text-muted-foreground" data-testid="path-why">
											{s.why.evidence === "statistical" ? "Often used with" : "Needed for"} <b className="font-medium text-foreground/80">{s.why.for}</b>: {s.why.how}
										</p>
									)}
									<div className="mt-2 flex flex-wrap gap-1.5">
										{s.read && (
											<button type="button" onClick={() => router.push(`/doc/${s.read!.doc}?s=${encodeURIComponent(s.read!.section)}&c=${encodeURIComponent(s.name)}`)} className="flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-accent" data-testid="path-read">
												<BookOpenTextIcon className="size-3.5" /> Read: {s.read.docTitle}{s.read.page ? `, p. ${s.read.page}` : ""}
											</button>
										)}
										<button type="button" disabled={busy} onClick={() => void ask({ title: `Teach me "${s.name}"${s.why ? `, as the step towards "${s.why.for}"` : ""}, from my own course material.${s.read ? ` It is in "${s.read.docTitle}"${s.read.page ? ` p. ${s.read.page}` : ""}.` : ""} Look for where else it shows up in my other courses.`, displayTitle: `Concept: ${s.name}`, ...(s.folders[0] ? { folder: s.folders[0] } : {}) })} className="flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-accent">
											<GraduationCapIcon className="size-3.5" /> Teach me
										</button>
									</div>
								</li>
							);
						})}
					</ol>
				</div>
			</div>
		</div>
	);
}
