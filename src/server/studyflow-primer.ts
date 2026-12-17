/**
 * How StudyFlow works, for the assistant (read from StudyFlow's own code and docs, AppsScript_Project: module6_triggers.js,
 * module5a_reflections.js, assignment_state.js, passport_state.js, rules.js, AppHeader.tsx, TodayView.tsx, workModel.ts,
 * docs/overhaul). The full text rides on studyflow_actions' answer, so the assistant reads it whenever it touches StudyFlow;
 * the always-on prompt (shared/17-the-app.md) carries only a short core. Pure data: no imports.
 *
 * ACTION_NOTES holds one plain line per action the assistant may use: what it does and its side effects (replan, moves,
 * undo). tests/studyflow-primer.test.ts fails when a write in StudyFlow's catalog the assistant may use has no line here.
 */

export const STUDYFLOW_PRIMER = `How StudyFlow works:
- It is the learner's planner over their Google Calendar. Fixed things (lectures, exams, their own events such as "MB: ROS with mate", sleep 23:20-07:20) stay put; StudyFlow's scheduler places study blocks ("Deep Work · <course>: <task>") in the free time around them, for the open tasks and their due dates. Blocks the learner placed or moved by hand are locked and kept.
- Replans: the scheduler runs every morning (07:15), in the evening, after a timetable sync, and inside create_event, add_task, do_today, lean_in, skip_task, release_cleared_slots, schedule_lecture_exercise and passport_plan_node. Adding or moving an event therefore replans by itself: blocks that collide with it move elsewhere (new times, new block ids). StudyFlow's own screens also replan about 5 s after other changes. The learner can replan any time: the ⋯ More menu in StudyFlow's header, Plan, "Replan now" ("Pull study blocks earlier" packs blocks earlier). You cannot replan from here.
- Status of a piece of work (Work screen): "On track" (on_track: the plan gets it ready by its date), "Tight" (crunch: needs more than the normal 2 blocks a day), "Won't fit" (infeasible: over the 4-block maximum, or overdue). A day holds at most 4 blocks.
- Kinds: an event is a fixed calendar entry; StudyFlow names it by its title (a plain title is a personal event, course "Personal"; "exam" makes an exam task). A study block is the scheduler's. A task is work with hours and a due date (assignments, readings, exam prep; subtasks are steps of one); its blocks are planned from it. An exam is a task with a sitting. Lectures and handledning come from the timetable.
- Lecture clashes show on Today under "Needs you" ("Which lecture did you go to?"); the other goes to Catch-up, which the learner books themselves (never placed automatically).
- Focus: minutes studied are logged per task and day (the study timer here sends them). Reflections per block: done or undone, flow or stuck (two stuck in a row suggests handledning). Energy 1-5 sets the pace (1 is a rest day, today only). The passport is each course's requirement tree (parts, steps, attempts); its writes are locked and reversible. Attention items are passport questions to answer or snooze.
- After a write, the studyflow tool reads the day again and tells you what StudyFlow moved and whether anything still overlaps: say that plainly. Its answer is checked, never a guess.`;

/** The writes that run StudyFlow's scheduler inside the call (module6_triggers.js): slow (a replan is 30-60 s) and they move other blocks. */
export const REPLANNING = new Set(["create_event", "add_task", "do_today", "lean_in", "skip_task", "release_cleared_slots", "schedule_lecture_exercise", "passport_plan_node"]);

const R = " Replans by itself.";
export const ACTION_NOTES: Readonly<Record<string, string>> = {
	// Blocks and sessions
	create_event: `Adds a fixed event (title, startTime, endTime as local YYYY-MM-DDTHH:MM, course). category "exam" makes it an exam task; lecture, exercise or lab only colour it; anything else is a personal event (named by its title).${R} Undo: delete it in StudyFlow.`,
	edit_block: "Renames a block or rewrites its notes (eventId, title, description). No replan. Undo: edit_block with the old values (studyflow_undo).",
	defer_session: "Moves a block to tomorrow and locks it there (eventId). The way to get one block out of a clash. No replan.",
	release_block: "\"Not now\": deletes the block and keeps its slot empty (eventId); the work goes back to be planned at the next replan. Undo: release_cleared_slots.",
	release_cleared_slots: `Lets the planner use slots that were kept empty again.${R}`,
	push_session: "Marks a block pushed (record only: the calendar does not move until StudyFlow's next replan). Prefer defer_session to move one now.",
	restore_session: "Takes back push_session (the block counts as active again).",
	work_now: "Starts studying now: a locked block from now for N minutes (10-600); planned blocks it covers are freed. No replan.",
	keep_momentum: "Marks the current block flow and pulls the next block to now.",
	pause_today: "Takes the rest of today off: an all-day Day Off, today's remaining blocks deleted. Undoing it is done in StudyFlow.",
	reflect_session: "How a block went: reflection done / undone / flow / stuck / clear (eventId, sessionId). A tick credits no minutes. Undo: the opposite word.",
	log_focus_session: "Credits studied minutes to a task or course for the day (adds up: never sent twice).",
	study_now_set: "Shows in StudyFlow what is being studied now (the timer here does it).",
	study_now_clear: "Clears \"studying now\" (only the side that set it).",
	// Tasks and work
	add_task: `Adds a piece of work (title, course, due, hours).${R} Undo: delete it in StudyFlow.`,
	update_task: "Changes one task's fields: completed, estHours/deltaHours, dueAtMs, priority, urgent, chunkMin, quantities (taskId). No replan on the server (the next one follows it). The reply carries the undo.",
	do_today: `Puts a task first today (taskId; clear takes it back).${R}`,
	lean_in: `Gives one task first claim until a date (taskId, until; clear takes it back).${R}`,
	skip_task: `Closes a task as skipped (taskId; restore reopens it).${R}`,
	restore_task: "Brings back a deleted task (taskId) under a new id; its blocks come at the next replan.",
	adjust_assignment_hours: "Changes an assignment's estimated hours by a delta (assignmentId, deltaHours). No replan.",
	complete_assignment: "Marks an assignment completed (assignmentId). No replan.",
	repay_debt: "Logs study done elsewhere against owed catch-up time (course, hours).",
	set_energy: "Sets the pace, score 1-5 (1 is a rest day for today only).",
	schedule_lecture_exercise: `Turns a lecture's exercise into a task (eventId, taskText, hours).${R}`,
	// Handledning
	anchor_handledning: "Ties an assignment to its next handledning session (assignmentId, handledningEventId).",
	resolve_handledning: "Clears a course's stuck flags and queued questions after handledning (course).",
	queue_handledning_question: "Saves a question to ask at handledning (taskId or assignmentId, question).",
	// Courses, lectures, exams
	register_course: "Declares a course (code, name). Safe to repeat.",
	update_course_policy: "Changes one course setting (alias, colour, priority, lecture mode, pre-read/review). The reply carries the undo.",
	customize_lecture: "Changes one lecture's settings (pre-read, review, tasks) or a whole series (scope).",
	mark_lecture: "Marks a lecture attended / missed / skipped (eventId); missed time is owed as catch-up.",
	choose_lecture: "Answers a lecture clash (key, choice): the other lecture goes to Catch-up. Cannot be undone.",
	moment_choose: "Picks which of two overlapping things to attend. The reply carries the undo.",
	restore_today_lecture: "Brings back a lecture removed from today (course), from the timetable.",
	exam_answer: "Records an exam decision: mine / not_mine / defer / passed / failed / absent / reopen (taskId). Never deletes.",
	refresh_exam_questions: "Recomputes which exam questions StudyFlow asks.",
	// Passport (locked and reversible in StudyFlow; the learner's undo is there)
	passport_create: "Creates a course's passport (requirements). Previewed first; refuses when one exists.",
	passport_add_node: "Adds a part to a passport (courseId, parentId, name, estimateHours, dueBy).",
	passport_edit_node: "Changes one passport part's fields (nodeId, fields).",
	passport_record_step: "Records a step on a part: done, handed in, passed, failed (courseId, nodeId, step, attempt). Safe to repeat.",
	passport_attendance: "Answers an attendance question on a part (courseId, nodeId, answer).",
	passport_skip_attempt: "Skips an attempt (sitting) of a part to a later date.",
	passport_split_twin: "Splits a part that is tied to two tasks.",
	passport_log_focus: "Credits minutes to a passport part.",
	passport_link_task: "Ties a passport part to an existing task (courseId, nodeId, taskId).",
	passport_plan_node: `Makes a passport part a task and plans it.${R}`,
	passport_apply_patch: "Applies a passport change set; previewed and refused if it would remove anything.",
	// Attention
	attention_answer: "Answers or snoozes a passport question: later / dont_know / seen (key). Undo: attention_restore.",
	attention_restore: "Takes back an attention answer.",
	attention_checkin: "Stamps the weekly check-in as done.",
	// Reads worth knowing
	get_cockpit_state: "Read: blocks, events, open work and exams for a day or a range (startDateMs, endDateMs).",
	inspect_calendar_events: "Read: the raw calendar between from and to (ISO), every event and block, uncached: the ground truth after a change.",
	inspect_tasks: "Read: stored task records, closed ones too (ids or course).",
	get_pending_overlaps: "Read: open lecture clashes.",
	explain_plan: "Read: why a block sits where it is (blockId).",
	get_catch_up: "Read: owed catch-up minutes per course.",
	get_progress: "Read: studied time per day and course (days).",
	get_focus_report: "Read: focus by day and hour (days).",
	get_passports: "Read: a course's passport (courseId).",
	get_attention: "Read: open passport questions.",
	get_lectures: "Read: upcoming lectures (days).",
	inspect_week: "Read: the week's blocks and load.",
	inspect_tomorrow: "Read: tomorrow's plan.",
	do_now: "Listed as a read, but it MOVES a block to now and locks it (eventId). Only on the learner's word.",
	data_epoch: "Read: StudyFlow's data version; it changes on every write.",
};

/** The catalog line's human part for one action, empty when there is none. */
export const noteFor = (name: string): string => ACTION_NOTES[name] ?? "";
