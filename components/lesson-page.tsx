"use client";

import { MessageListen } from "@/components/message-listen";
import type { ReactNode } from "react";
import { AnsweredCard } from "@/components/answered-card";
import { MessageResponse } from "@/components/ai-elements/message";
import type { LhViewMessage, LhViewPart, LessonActivity, LessonPage, LessonSection, QuestionAnswerData } from "@/src/core";

/**
 * The lesson page (DESIGN 7.5): the transcript as a document. Sections as continuous prose, each followed by its
 * activity inline: the open one through `renderOpenActivity` (the shell mounts the question dock's own form there),
 * answered ones as the graded card with the teacher's feedback right under it. The transcript underneath is unchanged;
 * this is only a different view of it, so recovery and persistence keep working.
 */
export function LessonPageView({
	page,
	renderOpenActivity,
	renderArtifact,
	renderSteer,
	onShowChat,
	askRuns,
}: {
	page: LessonPage;
	/** Ask run per answered question (core askRunsByCall): the answer card shows on the second ask. */
	askRuns?: ReadonlyMap<string, number>;
	/** The open activity's answer controls, mounted inline after its section. */
	renderOpenActivity: (activity: LessonActivity) => ReactNode;
	/** Demo, lab and image cards the section produced (the shell's artifact registry). */
	renderArtifact?: (part: LhViewPart, index: number) => ReactNode;
	/** A background job's delivery (demo, lab, figure), shown in the section where it arrived. */
	renderSteer?: (message: LhViewMessage) => ReactNode;
	/** The toggle back to the chat view. */
	onShowChat: () => void;
}) {
	const { header } = page;
	const title = [header.course, header.lessonTitle].filter(Boolean).join(" · ");
	return (
		<div data-testid="lesson-page" className="flex flex-col gap-5">
			<header data-testid="lesson-header" className="flex flex-col gap-2 border-b border-border pb-3 font-ui text-xs text-muted-foreground">
				<div className="flex items-center justify-between gap-3">
					<div className="min-w-0 truncate font-medium uppercase tracking-wide">{title || "Lesson"}</div>
					<button
						type="button"
						data-testid="lesson-view-toggle"
						onClick={onShowChat}
						className="shrink-0 cursor-pointer rounded-sm border border-border px-2 py-1 transition-colors hover:bg-accent"
					>
						Chat view
					</button>
				</div>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
					{header.sectionNumber > 0 && <span>Section {header.sectionNumber}</span>}
					{header.minutesLeft !== undefined && <span>{header.minutesLeft} min left in this block</span>}
					{header.pastBlock && <span>Past the block, the minutes still count</span>}
				</div>
				{header.agenda && (
					<div data-testid="lesson-agenda" className="flex flex-col gap-0.5">
						<span className="text-foreground">{header.agenda.frame}</span>
						{header.agenda.plan && <span>{header.agenda.plan}</span>}
					</div>
				)}
				{header.map && header.map.length > 1 && (
					<ol data-testid="lesson-map" className="flex flex-wrap gap-1.5">
						{header.map.map((l) => (
							<li
								key={l.id}
								aria-current={l.here ? "step" : undefined}
								title={l.status === "done" ? "Done" : l.here ? "You are here" : "Not yet"}
								className={`rounded-sm border px-1.5 py-0.5 ${l.here ? "border-foreground text-foreground" : l.status === "done" ? "border-border line-through opacity-60" : "border-border"}`}
							>
								{l.title}
							</li>
						))}
					</ol>
				)}
			</header>

			{page.sections.length === 0 && (
				<p data-testid="lesson-starting" className="text-sm text-muted-foreground">
					The lesson is starting.
				</p>
			)}

			{page.sections.map((s) => (
				<SectionView key={s.id} section={s} askRuns={askRuns} renderOpenActivity={renderOpenActivity} renderArtifact={renderArtifact} renderSteer={renderSteer} />
			))}

			{renderSteer && page.orphanSteers.map((m) => <div key={m.id}>{renderSteer(m)}</div>)}
		</div>
	);
}

function SectionView({
	section,
	renderOpenActivity,
	renderArtifact,
	renderSteer,
	askRuns,
}: {
	section: LessonSection;
	askRuns?: ReadonlyMap<string, number>;
	renderOpenActivity: (activity: LessonActivity) => ReactNode;
	renderArtifact?: (part: LhViewPart, index: number) => ReactNode;
	renderSteer?: (message: LhViewMessage) => ReactNode;
}) {
	const a = section.activity;
	const testId = section.kind === "section" ? "lesson-section" : `lesson-${section.kind}`;
	return (
		<section data-testid={testId} className="group flex flex-col gap-3">
			{section.kind !== "section" && (
				<div className="font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
					{section.kind === "synthesis" ? "Putting it together" : "What we have now"}
				</div>
			)}
			{section.text && (
				<div className="lh-prose">
					<MessageResponse>{section.text}</MessageResponse>
				</div>
			)}
			{/* The newest block, as in the chat view (C15): never the section from its first line. */}
			<MessageListen text={section.lastBlock} />
			{renderArtifact && section.artifacts.map((p, i) => <div key={i}>{renderArtifact(p, i)}</div>)}
			{renderSteer && section.steers.map((m) => <div key={m.id}>{renderSteer(m)}</div>)}
			{a?.status === "answered" && (
				<>
					<AnsweredCard answer={a.answer as QuestionAnswerData} input={a.input} askRun={askRuns?.get(a.toolCallId)} />
					{a.feedback && (
						<div data-testid="lesson-feedback" className="lh-prose border-l-2 border-border pl-3">
							<MessageResponse>{a.feedback}</MessageResponse>
						</div>
					)}
				</>
			)}
			{a && a.status !== "answered" && <div data-testid="lesson-activity">{a.status === "open" ? renderOpenActivity(a) : null}</div>}
			{section.learner && (
				<>
					<div className="border-l-2 border-border pl-3 font-ui text-xs">
						<div className="font-medium uppercase tracking-wide text-muted-foreground">You</div>
						<div className="whitespace-pre-wrap text-foreground">{section.learner.text}</div>
					</div>
					{section.learner.feedback && (
						<div data-testid="lesson-feedback" className="lh-prose border-l-2 border-border pl-3">
							<MessageResponse>{section.learner.feedback}</MessageResponse>
						</div>
					)}
				</>
			)}
		</section>
	);
}
