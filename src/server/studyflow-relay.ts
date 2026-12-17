/**
 * THE RELAY REGISTRY (docs/STUDYFLOW_SEAMS.md 3): one declared relay per kind of state the study app and StudyFlow share.
 * StudyFlow owns the plan and the ledger; this app owns teaching state. Every StudyFlow catalog action of kind read or
 * write appears here, in a relay row or in EXCLUDED with a written reason, and every piece of app state is declared in
 * APP_STATE_KINDS. tests/studyflow-relay.test.ts fails on any action or app state nobody has thought about.
 *
 * How a row's action travels (`via`):
 *   outbox     the app writes it by itself on an event (finish, lesson done, a date typed...), through the one durable queue
 *              (studyflow-outbox.ts): idempotent per intent, retried on a timer, dead-lettered and shown when refused
 *   live       the app calls it directly because it needs the answer at once (studying-now heartbeat, course creation)
 *   read       the app reads it itself, refreshed when StudyFlow's data epoch moves (and on a short TTL)
 *   assistant  reachable on the learner's word through the assistant's studyflow tool: act at once, then show the undo
 *   transport  the plumbing of the relay itself (epoch, catalog, batched reads)
 * EXCLUDED actions are refused to the assistant too (replans, settings, StudyFlow's own machinery: approved write policy).
 * Admin and destructive actions are excluded by class. The app's own everyday writes (harness_sync, rename_course,
 * catch_up_seen, missed_lecture_seen, routine_set) are not admin in StudyFlow: they need no key and wait in the queue until
 * StudyFlow takes them.
 * One narrow exception: studyflow_undo of an item the assistant (or a relay) itself created runs StudyFlow's matching delete
 * (delete_event, delete_task) for exactly the id StudyFlow returned, from the undo log only (studyflow-actions.ts removeOwn). StudyFlow allows these two deletes without a key since 12 Nov (@491); an older StudyFlow answers forbidden and the undo stays in the log.
 *
 * Pure data and pure helpers: no imports, so the guard test and any module can read it.
 */

export type Via = "outbox" | "live" | "read" | "assistant" | "transport";
export interface RelayAction { action: string; via: Via; when?: string }
export interface RelayRow {
	kind: string;
	owner: "sf" | "app" | "shared";
	/** Plain words, for the assistant's context. */
	label: string;
	appToSf: RelayAction[];
	sfToApp: RelayAction[];
	/** How far back and forward the app can look (days), when the kind has a history. */
	window?: { backDays: number; forwardDays: number };
	ui: "shown" | "assistant-only" | "none";
	/** A direction deliberately not relayed, and why. */
	exclusion?: string;
}

const out = (action: string, when: string): RelayAction => ({ action, via: "outbox", when });
const live = (action: string, when: string): RelayAction => ({ action, via: "live", when });
const rd = (action: string, when = "epoch change, short cache"): RelayAction => ({ action, via: "read", when });
const ai = (...actions: string[]): RelayAction[] => actions.map((action) => ({ action, via: "assistant" as const, when: "on the learner's word" }));

export const RELAYS: readonly RelayRow[] = [
	{
		kind: "calendar-blocks", owner: "sf", label: "Calendar blocks (the day stream)", ui: "shown",
		window: { backDays: 30, forwardDays: 60 },
		appToSf: ai("edit_block", "push_session", "restore_session", "defer_session", "release_block", "release_cleared_slots", "work_now", "do_today", "lean_in", "skip_task", "keep_momentum", "pause_today", "restore_today_lecture", "choose_lecture"),
		sfToApp: [rd("get_cockpit_state"), rd("inspect_calendar_events", "the raw calendar, read fresh just before and after an assistant write: to check it landed and say what StudyFlow moved"), ...ai("inspect_calendar_events", "inspect_blocks", "inspect_tomorrow", "inspect_week", "explain_plan", "do_now", "get_pending_overlaps")],
	},
	{
		kind: "block-done", owner: "sf", label: "A block ticked done", ui: "shown",
		appToSf: [out("reflect_session", "a block-tied session finished as done, or its lesson marked done")],
		sfToApp: [rd("get_cockpit_state")],
	},
	{
		kind: "reflections", owner: "sf", label: "How a block went (flow, stuck)", ui: "shown",
		appToSf: [out("reflect_session", "Finish: how it went")],
		sfToApp: [rd("get_cockpit_state", "the block's reflection, at epoch change, into the assistant's context")],
	},
	{
		kind: "tasks", owner: "sf", label: "Open work (tasks, assignments)", ui: "shown",
		appToSf: [out("update_task", "Finish: the whole task is finished"), out("add_task", "dated work found on a course page"),
			...ai("add_task", "update_task", "complete_assignment", "adjust_assignment_hours", "restore_task", "exam_answer", "schedule_lecture_exercise", "anchor_handledning", "resolve_handledning", "queue_handledning_question")],
		sfToApp: [rd("get_cockpit_state"), ...ai("inspect_tasks", "get_homework_list", "get_item_kind", "preview_exam_allocation", "draft_extension", "get_decision_log")],
	},
	{
		kind: "focus-minutes", owner: "sf", label: "Minutes studied (StudyFlow's ledger, Focus and pomodoro)", ui: "shown",
		window: { backDays: 90, forwardDays: 0 },
		appToSf: [out("log_focus_session", "every finished session: its block or work, else matched by course and time, else the course"), ...ai("repay_debt", "passport_log_focus")],
		sfToApp: [rd("get_progress", "epoch change, into Studied today and the assistant, minus what this app sent"), ...ai("get_focus_report")],
	},
	{
		kind: "studying-now", owner: "shared", label: "What is being studied right now", ui: "shown",
		appToSf: [live("study_now_set", "timer start and every 5 minutes"), out("study_now_clear", "timer stop; queued and sent again when StudyFlow was not reached")],
		sfToApp: [rd("study_now_get", "every 30 s while a page is open")],
	},
	{
		kind: "passport", owner: "sf", label: "Course passport (parts and steps)", ui: "assistant-only",
		appToSf: [out("passport_record_step", "a module's lessons are all done, or Finish says the step is done"), live("passport_create", "course setup"), live("passport_apply_patch", "course setup"),
			...ai("passport_add_node", "passport_edit_node", "passport_attendance", "passport_split_twin", "passport_skip_attempt", "passport_link_task", "passport_plan_node", "moment_choose")],
		sfToApp: [rd("get_passports"), ...ai("get_passport_history")],
	},
	{
		kind: "lectures", owner: "sf", label: "Lectures attended, missed, owed", ui: "shown",
		appToSf: [out("mark_lecture", "the attended tap (also pushed once StudyFlow is connected)"), ...ai("customize_lecture")],
		sfToApp: [rd("get_course_policy"), rd("catch_up_list"), ...ai("get_lectures", "missed_lectures_get")],
	},
	{
		kind: "catch-up", owner: "sf", label: "Catch-up list", ui: "shown",
		appToSf: [out("catch_up_seen", "a catch-up session for a lecture or block finished as done")],
		sfToApp: [rd("catch_up_list"), ...ai("get_catch_up")],
	},
	{
		kind: "courses", owner: "sf", label: "Courses", ui: "shown",
		appToSf: [live("update_course_policy", "a course made here"), ...ai("register_course", "update_course_policy")],
		sfToApp: [rd("get_courses"), ...ai("get_course_policies", "get_containers")],
	},
	{
		kind: "course-rename", owner: "sf", label: "Course names", ui: "shown",
		appToSf: [out("rename_course", "a linked course renamed here")],
		sfToApp: [rd("course_renames_get", "epoch change")],
	},
	{
		kind: "exam-dates", owner: "sf", label: "Exam dates and re-exams", ui: "shown",
		appToSf: [out("create_event", "an exam date typed here that StudyFlow does not have"), ...ai("refresh_exam_questions")],
		sfToApp: [rd("get_cockpit_state", "the exams in the stream, and the passport's aimed sitting")],
	},
	{
		kind: "teaching-progress", owner: "app", label: "Mastery, lessons and readiness (this app's teaching state)", ui: "none",
		appToSf: [out("harness_sync", "a finished session in a linked course")],
		sfToApp: [...ai("harness_metrics")],
		exclusion: "StudyFlow has no mastery of its own to send back; it reads what harness_sync sends.",
	},
	{
		kind: "energy", owner: "sf", label: "Today's energy", ui: "assistant-only",
		appToSf: ai("set_energy"), sfToApp: [],
		exclusion: "StudyFlow uses it to plan; the app has nothing to show from it.",
	},
	{
		kind: "attention", owner: "sf", label: "StudyFlow's questions to the learner", ui: "assistant-only",
		appToSf: ai("attention_answer", "attention_restore", "attention_checkin"), sfToApp: ai("get_attention"),
	},
	{
		kind: "routines", owner: "sf", label: "Routines", ui: "assistant-only",
		appToSf: [], sfToApp: ai("routines_get"),
		exclusion: "Setting a routine is done in StudyFlow; the app only reads them.",
	},
	{
		kind: "settings", owner: "sf", label: "StudyFlow's settings (read only)", ui: "assistant-only",
		appToSf: [], sfToApp: ai("get_system_settings", "get_event_types", "get_timeedit_feeds", "get_course_tokens"),
		exclusion: "Settings are changed in StudyFlow only (approved write policy).",
	},
	{
		kind: "change-watch", owner: "sf", label: "Change watching and the catalog", ui: "none",
		appToSf: [], sfToApp: [{ action: "data_epoch", via: "transport" }, { action: "describe_actions", via: "transport" }, { action: "batch_read", via: "transport" }],
	},
];

const REPLAN = "Replans the calendar. Replans stay in StudyFlow (approved write policy: deletes, replans, settings and admin actions are out of the assistant's reach).";
const MACHINERY = "StudyFlow's own setup or maintenance machinery, not study state; done in StudyFlow.";
const SETTINGS = "Changes StudyFlow's settings or feeds; settings stay in StudyFlow (approved write policy).";
const APP_OWN = "A write the app sends itself, through its own queue, with its own checks; not offered to the assistant as a tool.";
const DIAGNOSTIC = "A maintenance diagnostic of StudyFlow, not study state.";

/** Catalog actions of kind read or write that are deliberately not relayed, each with its reason. Refused to the assistant. */
export const EXCLUDED: Readonly<Record<string, string>> = {
	reflect: "The older form of reflect_session, kept for StudyFlow's old screens; the app sends reflect_session.",
	force_refresh_cockpit: "Recomputes StudyFlow's cached plan; the app reads get_cockpit_state and watches data_epoch instead.",
	schedule_dry_run: REPLAN, schedule_run: REPLAN, rebalance: REPLAN, pipeline: REPLAN, rerun_pipeline_with_debt: REPLAN,
	blackout_rebase: REPLAN, polish_calendar: REPLAN, post_lecture: REPLAN, add_debt: REPLAN,
	harness_sync: APP_OWN, rename_course: APP_OWN, catch_up_seen: APP_OWN, missed_lecture_seen: APP_OWN, routine_set: APP_OWN,
	correct_focus_minutes: "The app takes back minutes it logged wrongly (audited, once per correction id); never an assistant action.",
	delete_event: "Only the app's undo log removes what the app itself created, by the id StudyFlow returned; the assistant has no general delete.",
	delete_task: "Only the app's undo log removes what the app itself created, by the id StudyFlow returned; the assistant has no general delete.",
	list_legacy_placeholders: MACHINERY, generate_dashboard: MACHINERY, create_manual: MACHINERY, resolve_triage: MACHINERY,
	resolve_event_scope_chain: MACHINERY, assign_event_to_container: MACHINERY, save_container: MACHINERY, grant_override: MACHINERY,
	save_system_settings: SETTINGS, update_system_settings: SETTINGS, save_event_type: SETTINGS, save_declared_satellite: SETTINGS,
	focus_experiment: SETTINGS, add_course_feed: SETTINGS, sync_course: SETTINGS, sync_timeedit: SETTINGS, sync_canvas: SETTINGS,
	get_ops_health: DIAGNOSTIC, integrity_scan: DIAGNOSTIC, migration_status: DIAGNOSTIC, inspect_uid_map: DIAGNOSTIC,
	inspect_satellites: DIAGNOSTIC, triggers: DIAGNOSTIC, healthcheck: DIAGNOSTIC, status: DIAGNOSTIC, list_triage: DIAGNOSTIC,
};

/** Why an admin, destructive, sim or demo action is excluded: by its class, from StudyFlow's own catalog. */
export function exclusionByKind(kind: string, name: string): string | null {
	if (/^(sim|demo)_/.test(name)) return "A simulation or demo action of StudyFlow's test harness.";
	if (kind === "destructive") return "Removes or wipes things; the learner does that in StudyFlow itself.";
	if (kind === "admin") return "An administrative action; the learner does it in StudyFlow.";
	return null;
}

/** Every action a row names, with the rows. */
export function relayedActions(): Map<string, { kind: string; via: Via; dir: "appToSf" | "sfToApp" }[]> {
	const m = new Map<string, { kind: string; via: Via; dir: "appToSf" | "sfToApp" }[]>();
	for (const r of RELAYS) {
		for (const a of r.appToSf) m.set(a.action, [...(m.get(a.action) ?? []), { kind: r.kind, via: a.via, dir: "appToSf" }]);
		for (const a of r.sfToApp) m.set(a.action, [...(m.get(a.action) ?? []), { kind: r.kind, via: a.via, dir: "sfToApp" }]);
	}
	return m;
}

/**
 * The "no silent seam" check (tests/studyflow-relay.test.ts): every catalog action that is neither relayed nor excluded with
 * a reason, and every registry name StudyFlow no longer has. Empty means every seam is declared.
 */
export function relayGaps(catalog: readonly { name: string; aliases?: readonly string[]; kind: string }[]): string[] {
	const relayed = relayedActions();
	const gaps: string[] = [];
	for (const a of catalog) {
		const names = [a.name, ...(a.aliases ?? [])];
		if (names.some((n) => relayed.has(n))) continue;
		if (names.some((n) => (EXCLUDED[n] ?? "").trim())) continue;
		if (exclusionByKind(a.kind, a.name)) continue;
		gaps.push(`${a.name} (${a.kind}): not relayed and not excluded`);
	}
	const known = new Set(catalog.flatMap((a) => [a.name, ...(a.aliases ?? [])]));
	for (const n of [...relayed.keys(), ...Object.keys(EXCLUDED)]) if (!known.has(n)) gaps.push(`${n}: in the registry but not in StudyFlow's catalog`);
	return gaps;
}

/** The relay kind an app write belongs to (for the queue's items). */
export function relayKindOf(action: string): string | undefined {
	return relayedActions().get(action)?.find((x) => x.dir === "appToSf" && x.via !== "assistant")?.kind ?? relayedActions().get(action)?.[0]?.kind;
}

/** The assistant may run an action unless it is declared excluded (admin and destructive are refused by class elsewhere). */
export function assistantRefusal(names: readonly string[]): string | null {
	for (const n of names) if (EXCLUDED[n]) return EXCLUDED[n]!;
	return null;
}

/** The history window per kind, as one line for the assistant ("how far can I look"). */
export function historyWindowsText(): string {
	const parts = RELAYS.filter((r) => r.window).map((r) => `${r.label}: ${r.window!.backDays} days back${r.window!.forwardDays ? `, ${r.window!.forwardDays} ahead` : ""}`);
	return `How far StudyFlow can be looked at: ${parts.join("; ")}. Older or further: ask the studyflow tool with a date range.`;
}

/**
 * Every piece of app state, by interface field, with its relay kind or why it is not relayed. The guard test reads the
 * interfaces (TypeScript AST) and fails when a field is not listed here. A value starting with "app:" is app-owned and
 * not relayed, for the reason given.
 */
export const APP_STATE_KINDS: Readonly<Record<string, string>> = {
	// src/store/folders.ts FolderFile: a course folder
	"FolderFile.title": "course-rename",
	"FolderFile.name": "app: the course's full name as its material gives it, shown in place of StudyFlow's short name; the title stays StudyFlow's and still links the folder",
	"FolderFile.goal": "app: the learner's goal for the course, teaching state",
	"FolderFile.hoursPerDay": "app: the teacher's pace, teaching state",
	"FolderFile.why": "app: why the learner takes the course, teaching state",
	"FolderFile.plan": "teaching-progress",
	"FolderFile.progress": "teaching-progress",
	"FolderFile.examDate": "exam-dates",
	"FolderFile.examSource": "exam-dates",
	"FolderFile.studyflowCourse": "courses",
	"FolderFile.studyflowCode": "courses",
	"FolderFile.studyflowOrigin": "courses",
	"FolderFile.pendingRename": "course-rename",
	"FolderFile.designChatId": "app: which chat designed the course",
	"FolderFile.planVersion": "app: storage format of the plan",
	// src/server/studyflow.ts StudySession: one finished session (the app's log; StudyFlow's ledger gets the minutes)
	"StudySession.id": "focus-minutes",
	"StudySession.at": "focus-minutes",
	"StudySession.minutes": "focus-minutes",
	"StudySession.folder": "focus-minutes",
	"StudySession.label": "focus-minutes",
	"StudySession.doc": "app: the document read, teaching state",
	"StudySession.chat": "app: the chat it ran in",
	"StudySession.studyflow": "block-done",
	"StudySession.waiting": "focus-minutes",
	// StudyNow: the shared live signal
	"StudyNow.source": "studying-now",
	"StudyNow.label": "studying-now",
	"StudyNow.course": "studying-now",
	"StudyNow.taskId": "studying-now",
	"StudyNow.blockId": "studying-now",
	"StudyNow.startedMs": "studying-now",
	"StudyNow.folder": "studying-now",
	// src/core/contracts/course-plan.ts Module: a course plan module
	"Module.id": "passport", "Module.title": "passport", "Module.studyflow": "passport", "Module.studyflowPart": "passport",
	"Module.targetDate": "passport", "Module.needBy": "teaching-progress", "Module.lessons": "teaching-progress",
	"Module.skills": "teaching-progress", "Module.requires": "teaching-progress",
	"Module.why": "app: teaching content", "Module.brief": "app: teaching content", "Module.supports": "app: teaching content",
	// src/core/contracts/chat.ts ChatRecord: chats are app-owned; only the StudyFlow tie and catch-up record relate
	"ChatRecord.studyflow": "block-done",
	"ChatRecord.catchUp": "catch-up",
	"ChatRecord.lesson": "teaching-progress",
	"ChatRecord.folder": "teaching-progress",
};
/** ChatRecord fields not listed above are app-owned chat state (transcript, usage, settings): never relayed. */
export const APP_ONLY_INTERFACES: Readonly<Record<string, string>> = {
	ChatRecord: "app: a chat (transcript, title, usage, settings) belongs to this app; only its StudyFlow tie and catch-up record relate",
};
