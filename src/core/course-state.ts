/**
 * What a course page offers, derived from FACTS and nothing else (rules 44-46).
 *
 * No list of scenarios lives here. The course is described by independent fact dimensions (DIMENSIONS); every
 * screen is a pure function of them (courseView); tests/course-state.test.ts walks the FULL CROSS PRODUCT of the
 * dimensions' value sets, generated from this table, and asserts invariants over every combination.
 *
 * Roles (rule 45). StudyFlow owns: the course identity, calendar, exam sittings and attempts, passport parts and their
 * progress, work and dates. This app owns: the material, concepts, what the learner knows (evidence from their answers),
 * the lesson plan and the teaching, and it sends progress back. So StudyFlow's facts are SHOWN, never asked.
 *
 * No course-page action asks the learner what they know (user, 11 Nov: "asking me to enter what I know, how stupid is that"): the
 * view has no know-check action at all. A course that is not set up leads with setting it up (user, 12 Nov: "There should be a
 * button. That is what I should be seeing when I've started a new course"): the setup page gathers the course, then its Create
 * the plan starts with a conversation that finds what they hold, and the plan is written from it.
 *
 * The page leads with the course's REAL next thing (user, 12 Nov: "does it make sense that the default button is study for the
 * exam?"): what StudyFlow has planned today or due soonest in the course (ctx.next, the same pick Today makes), else a part still
 * to pass that is not the exam, else the chat last open here. Exam prep leads only when the exam is the next thing. Whatever
 * would have led otherwise stays beside it: never one forced path.
 */

export const DIMENSIONS = {
	/** Where the course came from: StudyFlow ("linked"), made here and put into StudyFlow ("created-here"), or neither. */
	link: ["none", "linked", "created-here", "lost", "unreachable"],
	/** What StudyFlow holds of the course's plan (passport). */
	sfPlan: ["none", "parts", "parts-with-progress"],
	/** The sitting the learner is aiming at, as StudyFlow has it. */
	sitting: ["none", "first-upcoming", "resit-upcoming", "all-past", "date-unknown"],
	/** What earlier attempts at the course's exam parts show; "awaiting-result": the exam was sat (its date is past) and StudyFlow has no result yet. */
	history: ["first-time", "failed-before", "missed-before", "partly-passed", "awaiting-result"],
	material: ["none", "some", "with-old-exams"],
	/** What the app knows about what the learner holds (server/learner-model.ts courseKnowledge): nothing, only their word or a pass
	 *  outside the app, or shown in judged answers (here, in the course check, or in another course). */
	knowledge: ["unknown", "claimed", "shown"],
	/** "stale": the material or StudyFlow changed after the plan was built. */
	appPlan: ["none", "built", "stale"],
	time: ["plenty", "tight", "over"],
	/** "awaiting-probe": gathered, waits for Create the plan; "awaiting-confirm": the plan is written and previewed and waits for the learner's yes. */
	setup: ["idle", "running", "awaiting-probe", "awaiting-confirm", "failed"],
	/** The guided Canvas walk (the material step): not started, going, or finished. */
	walk: ["idle", "running", "done"],
} as const;

export type CourseFacts = { [K in keyof typeof DIMENSIONS]: (typeof DIMENSIONS)[K][number] };
export type LinkState = CourseFacts["link"];

/** Every combination of the dimensions' values, generated from the table. */
export function* allFacts(): Generator<CourseFacts> {
	const keys = Object.keys(DIMENSIONS) as (keyof typeof DIMENSIONS)[];
	const at = (i: number, acc: Record<string, string>): Generator<CourseFacts> => {
		if (i === keys.length) return (function* () { yield { ...acc } as unknown as CourseFacts; })();
		const k = keys[i]!;
		return (function* () { for (const v of DIMENSIONS[k]) yield* at(i + 1, { ...acc, [k]: v }); })();
	};
	yield* at(0, {});
}
export const combinationCount = (): number => Object.values(DIMENSIONS).reduce((n, v) => n * v.length, 1);

/** Words and numbers the labels use; none of it decides anything. */
export interface CourseContext {
	slug: string;
	title?: string;
	/** The sitting the learner aims at, ready to read ("14 Jan"). */
	dateText?: string;
	passed?: readonly string[];
	unpassed?: readonly string[];
	/** The unpassed parts that are exams; when given, a re-exam date is asked for only while one is left. */
	unpassedExams?: readonly string[];
	partsTotal?: number;
	openWork?: number;
	/** The open StudyFlow tasks of the course, soonest first (title, due date ready to read). */
	openTasks?: readonly { title: string; dateText: string }[];
	attempt?: number;
	/** The exam sat whose result StudyFlow does not hold yet. */
	awaiting?: { what: string; dateText?: string; sat: boolean };
	lesson?: { title: string; started: boolean; first: boolean };
	/** The course's next thing in StudyFlow when it comes before the exam (a block planned today, else the open work due soonest), worded by the page (components/today-continue.ts pickCourseNext). */
	next?: { label: string; detail?: string; /** When it is due (ms), when it is a deadline; absent for a block planned today. */ dueAtMs?: number; /** StudyFlow's estimate of the work left, hours. */ workHours?: number };
	/** The sitting's time (ms), beside dateText: lets an exam within DUE_SOON lead a course not yet set up. */
	dateAt?: number;
	/** The clock, for the tests; the page leaves it out. */
	now?: number;
	/** The chat last open in this course that is not a lesson. */
	lastChat?: { title: string };
	/** The course check's chat (course setup): a stage of the setup, not a chat to carry on; it is the setup page that links to it. */
	checkChat?: string;
	/** A setup under way or stopped: what it is doing or why it stopped, in its own words. */
	setupNote?: string;
	/** The learner's own course (made here from a topic): its lesson plan is written here and nothing of it goes to StudyFlow. */
	own?: boolean;
	/** A rename StudyFlow has not confirmed yet, in its one wording ("Rename to MR waits for StudyFlow"). */
	pendingRename?: string;
}

const HOUR = 3_600_000;
/**
 * Work due this soon leads the course page whatever the setup state (user, 12 Nov: a hand-in due in hours sat behind "Set up this course").
 * 48 h covers "tomorrow or the day after"; a big task with more work left than that needs its estimate plus a day to be done in time.
 */
export const DUE_SOON_MS = 48 * HOUR;
export function dueSoon(dueAtMs: number | undefined, now: number, workHours = 0): boolean {
	return dueAtMs !== undefined && Number.isFinite(dueAtMs) && dueAtMs - now <= Math.max(DUE_SOON_MS, (workHours + 24) * HOUR);
}

export type ActionKind = "task" | "part" | "chat" | "progress" | "study" | "setup" | "retry-setup" | "refresh-plan" | "walk" | "add-files" | "lesson" | "practice" | "review" | "studyflow" | "result";
export interface CourseAction { kind: ActionKind; label: string; href: string; /** What it is and when, said under the button ("Project · planned 08:00"). */ detail?: string; /** A "part" action: the part's full name. */ subject?: string }
export type AskItem = "status" | "examDate" | "grade" | "worstQuestions";

export interface SetupWording {
	previewHeading: string;
	previewSummary(newParts: number, existing: number): string;
	confirmLabel: string;
	appliedHeading: string;
}

export interface CourseView {
	/** What the next steps are for, said once ("Get ready for the re-exam 11 Dec"); the buttons stay short. Absent when there is no sitting to prepare for. */
	goal?: string;
	primary: CourseAction;
	/** At most three. */
	secondary: CourseAction[];
	/** What StudyFlow knows, shown and never asked. */
	factsLine?: string;
	wording: SetupWording;
	/** Whether the sitting is a re-exam, and whether the course is exam prep at all (false: practice / review). */
	flags: { fromSf: boolean; resit: boolean; examPrep: boolean; tight: boolean };
	/** Aimed at the next sitting, and at the parts not yet passed once something was attempted. */
	target: { sitting: "next" | "none"; parts: "unpassed" | "all" };
	/** For a teaching session finding out what the learner holds: StudyFlow's facts (never asked of them), which parts come first, what only they can tell. Not an action: nothing here is shown as a button. */
	probe: { known: { sitting?: string; resit: boolean; attempt?: number; passed: string[]; unpassed: string[]; openWork: number } | null; focus: "unpassed" | "all"; ask: AskItem[] };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function setupWording(link: LinkState, course: string): SetupWording {
	if (link === "linked") return {
		previewHeading: `Adding to ${course} in StudyFlow`,
		previewSummary: (n, m) => (n ? `Adding ${plural(n, "new part")} to ${course} in StudyFlow · ${m} already there` : `Nothing new to add to ${course} in StudyFlow · ${m} already there`),
		confirmLabel: "Yes, add them to StudyFlow",
		appliedHeading: `Added to ${course} in StudyFlow`,
	};
	if (link === "created-here") return {
		previewHeading: `Creating ${course} in StudyFlow`,
		previewSummary: (n) => `Creating ${course} in StudyFlow with ${plural(n, "part")}`,
		confirmLabel: "Yes, create it in StudyFlow",
		appliedHeading: `Created ${course} in StudyFlow`,
	};
	return {
		previewHeading: "Your plan",
		previewSummary: (n, m) => plural(n + m, "part") + " in your plan",
		confirmLabel: "Save the plan",
		appliedHeading: "Plan saved",
	};
}

/** A course StudyFlow does not hold (or cannot answer for) is an app-only course: StudyFlow's dimensions say nothing. */
function effective(f: CourseFacts): CourseFacts {
	if (f.link === "linked" || f.link === "created-here") return f;
	return { ...f, sfPlan: "none", sitting: "none", history: "first-time" };
}

export function courseView(raw: CourseFacts, ctx: CourseContext): CourseView {
	const f = effective(raw);
	const sf = f.link === "linked" || f.link === "created-here";
	const course = ctx.title ?? ctx.slug;
	const upcoming = f.sitting === "first-upcoming" || f.sitting === "resit-upcoming" || f.sitting === "date-unknown";
	const past = f.sitting === "all-past" || (f.sitting !== "none" && f.sitting !== "date-unknown" && f.time === "over");
	const examPrep = upcoming && !past;
	const resit = f.sitting === "resit-upcoming" || f.history === "failed-before" || f.history === "missed-before";
	const attempted = f.history !== "first-time";
	const word = resit ? "re-exam" : "exam";
	const date = ctx.dateText && f.sitting !== "date-unknown" ? ` ${ctx.dateText}` : "";
	const goal = examPrep ? `Get ready for the ${word}${date}` : undefined;
	const focusUnpassed = attempted && !past;
	const href = {
		folder: `/folder/${ctx.slug}`,
		setup: `/course/new?folder=${ctx.slug}`,
		walk: `/course/new?folder=${ctx.slug}&walk=1`,
		review: `/review?folder=${ctx.slug}`,
	};

	/** Nothing is known of what the learner holds: the step is to study (for a sitting ahead, to study for it), never to ask them. */
	const study: CourseAction = { kind: "study", href: href.folder, label: examPrep ? `Study for the ${word}` : "Start studying" };
	const setup: CourseAction = {
		kind: "setup", href: href.setup,
		// Plain words: "Adding to MB in StudyFlow" is the setup page's heading (setupWording), and as a button it read like a state or an error.
		label: focusUnpassed ? "Plan the parts you have not passed" : examPrep ? (sf ? "Make a study plan" : "Set up your plan") : "Set up this course",
	};
	const walk: CourseAction = { kind: "walk", href: href.walk, label: f.walk === "running" ? "Continue the Canvas walk" : "Walk me through Canvas" };
	const addFiles: CourseAction = { kind: "add-files", href: href.folder, label: "Add the course's files" };
	const refresh: CourseAction = { kind: "refresh-plan", href: href.setup, label: `Update your plan: ${sf ? "material or StudyFlow changed" : "material changed"}` };
	const lesson: CourseAction = ctx.lesson
		? { kind: "lesson", href: href.folder, label: `${ctx.lesson.started ? "Continue" : ctx.lesson.first ? "Start" : "Next lesson"}: ${ctx.lesson.title}` }
		: { kind: "practice", href: href.folder, label: "Practice what you have studied" };
	const practice: CourseAction = { kind: "practice", href: href.folder, label: "Practice what you have studied" };
	const review: CourseAction = { kind: "review", href: href.review, label: "Review what you hold" };
	const awaiting = sf && f.history === "awaiting-result";
	const result: CourseAction = { kind: "result", href: href.folder, label: `Enter the ${ctx.awaiting?.what ? ctx.awaiting.what.toLowerCase() : "exam"} result` };
	const materialStep = f.material === "none" && f.walk !== "done" ? walk : addFiles;

	let primary: CourseAction;
	let rest: CourseAction[] = [];
	const unknown = f.knowledge === "unknown";
	const noMaterial = f.material === "none" && f.appPlan === "none";
	/** What leads when there is nothing to study from: the outline StudyFlow holds becomes the plan; otherwise the material is fetched. */
	const gather: CourseAction = f.sfPlan === "none" ? materialStep : setup;
	const notSetUp = f.appPlan === "none" && !ctx.own && !past;
	const notSetUpIdle = notSetUp;

	if (f.setup === "running") {
		primary = ctx.own
			? { kind: "progress", href: href.setup, label: "Writing your lesson plan", detail: ctx.setupNote ?? "This takes a few minutes. The first lesson appears here when it is ready." }
			: { kind: "progress", href: href.setup, label: "Setting up: see how far it is", ...(ctx.setupNote ? { detail: ctx.setupNote } : {}) };
	} else if (f.setup === "failed") {
		primary = { kind: "retry-setup", href: href.setup, label: ctx.own ? "The lesson plan stopped: try again" : "Setup stopped: see why and try again", ...(ctx.setupNote ? { detail: ctx.setupNote } : {}) };
	} else if (f.setup === "awaiting-probe") {
		// The course is gathered and waits for Create the plan (the check, then the plan): it carries on from its own page.
		primary = { kind: "progress", href: href.setup, label: "Continue setting up: create the plan" };
		// Waiting on the plan never hides studying: the course's work stays reachable beside it.
		rest = [study];
	} else if (f.setup === "awaiting-confirm") {
		// The plan is written and previewed: looking at it and saying yes is the one step (user, 13 Nov: it still said "Create the plan").
		primary = { kind: "setup", href: href.setup, label: "Look at your plan", detail: "It is ready. Read it and say yes to keep it." };
		rest = [study];
	} else if (past) {
		primary = f.appPlan !== "none" ? practice : unknown ? (noMaterial ? gather : study) : review;
		rest = [
			...(sf && f.sitting === "all-past" && (ctx.unpassedExams ? ctx.unpassedExams.length > 0 : attempted || (ctx.unpassed?.length ?? 0) > 0) ? [{ kind: "studyflow" as const, href: href.folder, label: "Add the re-exam date in StudyFlow" }] : []),
			...(f.appPlan !== "none" ? [review] : []),
		];
	} else if (notSetUp) {
		// Not set up yet: setting it up is the step. The material and the Canvas walk are on the setup page too; studying stays beside.
		primary = { ...setup, label: "Set up this course" };
		rest = [
			...(f.material === "none" && f.walk !== "done" ? [walk] : []),
			...(f.material === "none" ? [addFiles] : [study]),
			...(f.walk === "running" && f.material !== "none" ? [walk] : []),
		];
	} else if (unknown && f.appPlan === "built" && ctx.lesson) {
		// A lesson plan with a lesson to teach: that lesson is the step, not a generic "study" (a course made from a topic lands here).
		primary = lesson;
		rest = [practice];
	} else if (unknown && noMaterial) {
		// Nothing to study from: get the material, or plan from the outline StudyFlow holds. Never a study button that leads nowhere.
		primary = gather;
		rest = gather.kind === "walk" ? [addFiles] : [...(f.walk !== "done" ? [walk] : []), ...(gather.kind === "setup" ? [addFiles] : [])];
	} else if (unknown) {
		primary = study;
		rest = [
			...(f.appPlan === "stale" ? [refresh] : []),
			...(f.appPlan === "none" ? (f.material === "none" ? (f.sfPlan === "none" ? [materialStep] : [setup, ...(f.walk !== "done" ? [walk] : [])]) : [setup]) : []),
			...(f.walk === "running" && f.material !== "none" ? [walk] : []),
		];
	} else if (f.appPlan === "none") {
		primary = f.material === "none" && f.sfPlan === "none" ? materialStep : setup;
		rest = [
			...(primary.kind !== "walk" && f.material === "none" && f.walk !== "done" ? [walk] : []),
			...(primary.kind === "setup" && f.material === "none" ? [addFiles] : []),
		];
	} else if (f.appPlan === "stale") {
		primary = refresh;
		rest = [lesson];
	} else {
		primary = lesson;
		rest = [...(lesson.kind === "lesson" ? [practice] : [])];
	}
	// A course waiting on "Create the plan" is not set up yet either: the same rule applies, so work due soon still leads it.
	const waitingPlan = f.setup === "awaiting-probe" || f.setup === "awaiting-confirm";
	if (f.setup === "idle" || waitingPlan) {
		const notSetUp = notSetUpIdle || waitingPlan;
		// The real next thing leads; what led before stays beside it.
		const exams = ctx.unpassedExams;
		const tasks = (ctx.openTasks ?? []).map((t) => t.title.toLowerCase());
		/** A part still to pass that is not an exam and has no task in StudyFlow (one with a task is reached through the task). Only when StudyFlow says which parts are exams. */
		const loose = sf && exams ? (ctx.unpassed ?? []).filter((p) => !exams.includes(p) && !tasks.some((t) => t.startsWith(p.toLowerCase()))) : [];
		const typed = /^(\p{L}[\p{L} ]*):\s+(\S.*)$/u.exec(loose[0] ?? "");
		const partName = typed ? typed[2]! : loose[0] ?? "";
		const left = (ctx.unpassed ?? []).length;
		const part: CourseAction | null = loose.length
			? { kind: "part", href: href.folder, subject: loose[0]!, label: `Work on ${partName.length > 38 ? `${partName.slice(0, 37).trimEnd()}…` : partName}`, detail: `${typed ? `${typed[1]} · ` : partName.length > 38 ? `${partName} · ` : ""}${left === 1 ? "the only part left to pass" : "a part left to pass"}` }
			: null;
		const chat: CourseAction | null = ctx.lastChat ? { kind: "chat", href: href.folder, label: `Continue: ${ctx.lastChat.title.length > 36 ? `${ctx.lastChat.title.slice(0, 35).trimEnd()}…` : ctx.lastChat.title}`, detail: "The chat you had open here last" } : null;
		const task: CourseAction | null = ctx.next ? { kind: "task", href: href.folder, label: ctx.next.label, ...(ctx.next.detail ? { detail: ctx.next.detail } : {}) } : null;
		// Work or an exam due soon leads even a course not set up; otherwise a course not set up keeps setting it up as the step, the next thing beside it.
		const now = ctx.now ?? Date.now();
		const taskSoon = task && dueSoon(ctx.next?.dueAtMs, now, ctx.next?.workHours);
		const examSoon = examPrep && f.sitting !== "date-unknown" && dueSoon(ctx.dateAt, now);
		const urgent = taskSoon && !(examSoon && ctx.dateAt! < (ctx.next?.dueAtMs ?? Infinity)) ? task : examSoon ? study : null;
		const lead = urgent ? urgent : notSetUp ? null : task ?? (part && !examPrep ? part : null) ?? (chat && primary.kind === "study" && !examPrep ? chat : null);
		const beside = [...(notSetUp && task ? [task] : []), part, chat].filter((a): a is CourseAction => a !== null && a !== lead && !(a === part && task));
		if (lead) { rest = [primary, ...beside, ...rest]; primary = lead; }
		else rest = notSetUp ? [...(task ? [task] : []), ...rest, ...beside.filter((a) => a !== task)] : [...beside, ...rest];
	}
	if (f.walk === "running" && f.material !== "none" && primary.kind !== "walk" && !rest.some((a) => a.kind === "walk") && f.setup === "idle" && !past) rest = [walk, ...rest];
	if (f.sitting === "date-unknown" && sf && !past) rest.push({ kind: "studyflow", href: href.folder, label: "Add the exam date in StudyFlow" });
	let secondary = rest.filter((a, i) => a.kind !== primary.kind && rest.findIndex((b) => b.kind === a.kind) === i);
	const lead = [...(awaiting && primary.kind !== "result" ? [result] : [])];
	secondary = [...lead, ...secondary.filter((a) => !lead.some((l) => l.kind === a.kind))].slice(0, 3);

	// Facts line: what StudyFlow knows, shown.
	let factsLine: string | undefined;
	if (sf) {
		const bits: string[] = [];
		if (awaiting) bits.push(ctx.awaiting ? `${ctx.awaiting.what} ${ctx.awaiting.sat ? "sat" : "was"}${ctx.awaiting.dateText ? ` ${ctx.awaiting.dateText}` : ""}, result not in yet` : "Result not in yet");
		if (f.sitting === "first-upcoming" || f.sitting === "resit-upcoming") bits.push(`${resit ? "Re-exam" : "Exam"}${ctx.dateText ? ` ${ctx.dateText}` : ""}${ctx.attempt && ctx.attempt > 1 ? ` (attempt ${ctx.attempt})` : ""}`);
		else if (f.sitting === "date-unknown") bits.push("Exam: no date yet");
		else if (f.sitting === "all-past") bits.push("No later sitting is booked");
		if (ctx.partsTotal) bits.push(`${ctx.passed?.length ?? 0} of ${plural(ctx.partsTotal, "part")} passed`);
		else if (f.sfPlan !== "none") bits.push("has a plan of parts");
		if (ctx.openWork) bits.push(`${ctx.openWork} open ${ctx.openWork === 1 ? "assignment" : "assignments"}`);
		factsLine = bits.length ? `In StudyFlow: ${bits.join(" · ")}` : f.link === "created-here" ? "In StudyFlow: created from this course, nothing else there yet" : "In StudyFlow: nothing about dates or parts yet";
	} else if (f.link === "lost") factsLine = "StudyFlow no longer has this course. It keeps working here; dates and parts are no longer updated.";
	else if (f.link === "unreachable") factsLine = "StudyFlow is not answering. What it showed last may be out of date; the course works here meanwhile.";
	// A linked course keeps StudyFlow's name until StudyFlow confirms a rename: the wait is shown, never a second name (F-C-11).
	if (ctx.pendingRename) factsLine = factsLine ? `${factsLine} · ${ctx.pendingRename}` : ctx.pendingRename;

	const known = sf && (f.sfPlan !== "none" || f.sitting !== "none" || f.history !== "first-time");
	const ask: AskItem[] = [
		...(!known ? ["status" as const] : []),
		...(f.sitting === "none" || f.sitting === "date-unknown" ? ["examDate" as const] : []),
		"grade" as const,
		...(attempted ? ["worstQuestions" as const] : []),
	];

	return {
		...(goal ? { goal } : {}), primary, secondary, ...(factsLine ? { factsLine } : {}),
		wording: setupWording(f.link, course),
		flags: { fromSf: sf, resit: examPrep && resit, examPrep, tight: f.time === "tight" },
		target: { sitting: upcoming && !past ? "next" : "none", parts: focusUnpassed ? "unpassed" : "all" },
		probe: {
			known: known ? { ...(ctx.dateText && examPrep ? { sitting: ctx.dateText } : {}), resit, ...(ctx.attempt ? { attempt: ctx.attempt } : {}), passed: [...(ctx.passed ?? [])], unpassed: [...(ctx.unpassed ?? [])], openWork: ctx.openWork ?? 0 } : null,
			focus: focusUnpassed ? "unpassed" : "all",
			ask,
		},
	};
}
