"use client";

import { useEffect, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The course map during the course check (13 Nov, the Mobile Robotics check: "he hasn't even started at all with, like, for
 * example, ROS ... I have no idea"): every topic of the course in plain words, and where it stands: not yet, or asked
 * and holds / partly / new. Internals stay hidden (no ids, no beliefs, no gains). Each question card shows its own topic too.
 */
export type CheckTopicStatus = "not-yet" | "holds" | "partly" | "new";
export interface CheckTopic { id: string; label: string; status: CheckTopicStatus }
export interface CheckMap { topics: CheckTopic[]; current?: string }

/** The one opening question about the course as a whole (question-core OVERVIEW_STRAND). */
const OVERVIEW = "overview";

/** The course check's map for this folder, read again whenever `refresh` changes (each answer the check records). */
export function useCourseCheckMap(folder: string | undefined, refresh: unknown): CheckMap | null {
	const [map, setMap] = useState<CheckMap | null>(null);
	useEffect(() => {
		if (!folder) return;
		let live = true;
		fetch(`/api/course-check?folder=${encodeURIComponent(folder)}`, { cache: "no-store" })
			.then((r) => (r.ok ? r.json() : null))
			.then((j: CheckMap | null) => { if (live && j && Array.isArray(j.topics)) setMap(j); })
			.catch(() => {}); // no map: the check goes on without it
		return () => { live = false; };
	}, [folder, refresh]);
	return map;
}

/** A question's course topic in plain words, from the strand its call carries; undefined when it names none. */
export function topicOfStrand(map: CheckMap | null, input: unknown): string | undefined {
	const strand = (input as { strand?: unknown } | null | undefined)?.strand;
	if (typeof strand !== "string" || !strand.trim()) return undefined;
	if (strand.trim().toLowerCase() === OVERVIEW) return "The course as a whole";
	return map?.topics.find((t) => t.id === strand.trim())?.label;
}

/** The small topic label after a question card's kind ("Recall · ROS2 nodes, topics ..."). */
export function TopicTag({ topic }: { topic?: string }) {
	if (!topic) return null;
	return (
		<span className="min-w-0 truncate font-normal normal-case tracking-normal" data-testid="question-topic" title={topic}>
			· {topic}
		</span>
	);
}

const WORD: Record<CheckTopicStatus, string> = { "not-yet": "not yet", holds: "holds", partly: "partly", new: "new" };
const DOT: Record<CheckTopicStatus, string> = {
	"not-yet": "border border-muted-foreground/50 bg-transparent",
	holds: "bg-[var(--know-solid)]",
	partly: "bg-[var(--know-learning)]",
	new: "bg-muted-foreground/60",
};

/** The strip above the dock: one quiet line of dots (one per topic), opening to the topic list. */
export function CourseCheckMap({ map }: { map: CheckMap | null }) {
	const [open, setOpen] = useState(false);
	if (!map?.topics.length) return null;
	const asked = map.topics.filter((t) => t.status !== "not-yet").length;
	return (
		<div className="pointer-events-auto mb-2" data-testid="course-check-map">
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/40"
			>
				<span className="shrink-0 font-medium">Course topics</span>
				<span className="flex min-w-0 flex-1 flex-wrap items-center gap-1" aria-label={`${asked} of ${map.topics.length} topics asked about`}>
					{map.topics.map((t) => (
						<span key={t.id} title={`${t.label}: ${WORD[t.status]}`} className={cn("size-2 shrink-0 rounded-full", DOT[t.status], t.id === map.current && "ring-1 ring-foreground/70 ring-offset-1 ring-offset-background")} />
					))}
				</span>
				<ChevronDownIcon className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")} />
			</button>
			{open && (
				<div className="mt-1 max-h-80 overflow-y-auto rounded-xl border bg-card px-3 py-2.5 shadow-sm" data-testid="course-check-topics">
					<ul className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
						{map.topics.map((t) => (
							<li key={t.id} className="flex min-w-0 items-center gap-2">
								<span className={cn("size-2 shrink-0 rounded-full", DOT[t.status])} />
								<span className={cn("min-w-0 flex-1 truncate", t.status === "not-yet" && "text-muted-foreground", t.id === map.current && "font-medium text-foreground")} title={t.label}>{t.label}</span>
								<span className="shrink-0 text-xs text-muted-foreground">{t.id === map.current ? "now" : WORD[t.status]}</span>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
