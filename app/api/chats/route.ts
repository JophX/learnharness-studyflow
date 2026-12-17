import { chatListItems } from "@/lib/sidebar-initial";
import { syncCourseRenames } from "../../../src/server/studyflow.ts";
import { chainsForSelection, formatChainLine } from "@/src/core";
import { buildLessonStartSteer, lessonStartText, isChatPurpose, resolveSessionRole, newGraphContextMessage, type GraphContextPick } from "@/src/core";
import { compactionInFlight, createChat, deliverJobResult, ensureFolder, getFolder, isTurnRunning, markLesson, listChats, ensureDefaultModels, stores, titleFromPrompt } from "@/src/server";
import type { ChatListItem } from "@/src/core";
import { parseCatchUp } from "@/src/core/catch-up";
import { startCatchUp } from "@/src/server/catch-up";
import { companionInput } from "@/src/server/companion";
import { attachPlan, hoursLeftFor } from "@/src/server/start-studying";
import { studyflowCodeOf } from "@/src/core/studyflow-tie";
import { startWithPlan } from "@/src/server/lesson-plan/triggers";
import { recapLines } from "@/src/server/summaries";
import { graphNodes } from "@/src/server/learner-model";

/** The session picker's list: record-derived summaries (phase, pending
 *  question) + live liveness — a running turn marks the session busy
 *  (contracts.ts ChatListItem; the store can't see liveness, the route is
 *  the merge point). Owner, minimal-color round: background jobs NO LONGER
 *  count — the sidebar's Background agents section is their channel now
 *  (a running spinner per row would double-signal them), so busy means
 *  exactly "a teach turn is in flight". */
export async function GET() {
	const chats = chatListItems();
	return Response.json({ chats });
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { title?: unknown; kind?: unknown; graphContext?: unknown; folder?: unknown; lesson?: unknown; displayTitle?: unknown; planner?: unknown; review?: unknown; studyflow?: unknown; purpose?: unknown; studyStart?: unknown; catchUp?: unknown };
	// Catch-up (D02): a missed lecture and the minutes there are. Finds or creates the course folder, then creates or resumes
	// the session; needs no documents and no lesson plan.
	const catchUp = body.purpose === "catch-up" ? parseCatchUp(body.catchUp) : null;
	if (catchUp) {
		// A course StudyFlow has renamed keeps its folder: the renames are read first, so the new name finds it.
		await syncCourseRenames();
		return Response.json(startCatchUp(catchUp));
	}
	// Study (M03): open the session for this block's course lesson, or resume it. Work with no course plan has no
	// lesson to open: refused, so the client keeps the folder/document path.
	const study = body.studyStart === true && typeof body.folder === "string" && body.kind !== "practice" ? getFolder(body.folder) : null;
	if (body.studyStart === true && !study?.next) return Response.json({ error: "no course lesson to open" }, { status: 422 });
	const sfPick = (v: unknown) => (typeof v === "string" && v ? v : undefined);
	const sfRaw = (body.studyflow && typeof body.studyflow === "object" ? body.studyflow : {}) as Record<string, unknown>;
	const sfTarget = Object.fromEntries(Object.entries({ taskId: sfPick(sfRaw.taskId), blockId: sfPick(sfRaw.blockId), course: sfPick(sfRaw.course) }).filter(([, v]) => v));
	if (study) {
		const lesson = study.lessons.find((l) => l.id === (typeof body.lesson === "string" ? body.lesson : study.next));
		const existing = lesson?.status === "doing" && lesson.chatId ? stores.chatStore.getChat(lesson.chatId) : null;
		if (existing) {
			if (Object.keys(sfTarget).length) stores.chatStore.patchChat(existing.id, { studyflow: sfTarget });
			const startId = buildLessonStartSteer(existing.id).id;
			if (!existing.messages.some((m) => (m as { id?: string }).id === startId)) void deliverJobResult(buildLessonStartSteer(existing.id)).catch(() => undefined); // not lost: reopening the lesson re-checks for the start message and queues it again
			return Response.json({ id: existing.id, title: existing.title, resumed: true });
		}
	}
	const title = typeof body.displayTitle === "string" && body.displayTitle ? body.displayTitle : typeof body.title === "string" ? body.title : "";
	// Practice sessions (owner, 2026-10-04): kind "practice" marks the
	// record — the practice agent + its tools from turn 1, no extraction.
	// A plain start (no kind, folder, purpose, planner, review or StudyFlow target) is the learner talking: a companion chat, which becomes the lesson in place.
	const plain = body.kind === undefined && !body.folder && !body.purpose && body.planner !== true && body.review !== true && !body.studyStart && !body.studyflow && !body.catchUp;
	const kind = body.kind === "practice" ? ("practice" as const) : body.kind === "companion" || plain ? ("companion" as const) : undefined;
	const chat = createChat(titleFromPrompt(title || "Untitled session"), kind);
	// PER-SESSION MODELS (owner, 2026-09-28): a session owns its model +
	// thinking level from birth — stamped verbatim from the STRONG slot,
	// the new-session default. From here the strong slot never reaches
	// this session again: in-session picks write the session's own record
	// (PUT /api/chats/:id/settings). No strong slot configured (fresh BYOK
	// boot) → no stamp; the turn gate's 503 models_not_configured envelope
	// refuses honestly until the setup flow fills the slot.
	// The role decides the model and effort (DESIGN 11, settings.agent.sessionRoles):
	// a course-design session is the planner, a quick question the ask role,
	// tutoring the tutor role, everything else the teacher.
	const early = isChatPurpose(body.purpose) ? body.purpose : undefined;
	const wantsPlanner = body.planner === true && kind !== "practice";
	const role = wantsPlanner ? "planner" : early === "ask" ? "ask" : early === "tutor" ? "tutor" : "teacher";
	const stamp = resolveSessionRole(role, ensureDefaultModels());
	if (stamp) stores.chatStore.saveSettings(chat.id, stamp);
	// A button wrote the first message (its short label is the title): the view shows the label, not the generated request.
	if (typeof body.displayTitle === "string" && body.displayTitle && typeof body.title === "string" && body.title !== body.displayTitle) stores.chatStore.patchChat(chat.id, { opening: true });
	if (wantsPlanner) stores.chatStore.markPlanner(chat.id);
	// Started inside a folder: filed there. It is a real start (12 Nov opening policy, item 3): no synthetic probe_done, so the
	// teacher runs from turn one (core/chat-role.ts) and finds out what it needs from the facts. Starting a lesson links the lesson.
	const folderSlug = body.review === true ? ensureFolder("Mixed review") : typeof body.folder === "string" ? body.folder : null;
	const folder = folderSlug ? getFolder(folderSlug) : null;
	if (folder) {
		stores.chatStore.setFolder(chat.id, folder.slug);
		const lessonId = typeof body.lesson === "string" ? body.lesson : study?.next;
		if (lessonId && kind !== "practice") {
			markLesson(folder.slug, lessonId, "doing", { chatId: chat.id });
			stores.chatStore.patchChat(chat.id, { lesson: lessonId });
		} else if (folder.next) {
			stores.chatStore.patchChat(chat.id, { atLesson: folder.next });
		}
	}
	// A purpose (DESIGN 12): stored on the record; it is the teacher's from turn one, in a folder or not (core/chat-role.ts).
	const purpose = isChatPurpose(body.purpose) ? body.purpose : study ? ("lesson" as const) : undefined;
	if (purpose && kind !== "practice") stores.chatStore.patchChat(chat.id, { purpose });
	// Opened for StudyFlow work: the session brief reads this target.
	const sf = body.studyflow as { taskId?: unknown; blockId?: unknown; course?: unknown } | undefined;
	if (sf && typeof sf === "object") {
		const pick = (v: unknown) => (typeof v === "string" && v ? v : undefined);
		const studyflow = { taskId: pick(sf.taskId), blockId: pick(sf.blockId), course: pick(sf.course) };
		if (studyflow.taskId || studyflow.blockId || studyflow.course) {
			stores.chatStore.patchChat(chat.id, { studyflow: Object.fromEntries(Object.entries(studyflow).filter(([, v]) => v)) });
		}
	}
	// The session's map context (owner, 2026-10-04): the picked
	// propositions ride the CREATION — message[0] is a graph-context
	// marker (a separate custom message BEFORE the learner's first user
	// message), carrying the picks plus the reasoning chains among them.
	// The picks carry their own name/statement (what the learner saw at
	// pick time); the chains derive from the CURRENT graph snapshot.
	const rawPicks = (body.graphContext as { propositions?: unknown } | undefined)?.propositions;
	const picks: GraphContextPick[] = Array.isArray(rawPicks)
		? rawPicks
				.filter(
						(p): p is GraphContextPick =>
							typeof p === "object" &&
							p !== null &&
							typeof (p as GraphContextPick).id === "string" &&
							typeof (p as GraphContextPick).name === "string" &&
							typeof (p as GraphContextPick).statement === "string",
					)
					.slice(0, 64)
			: [];
	if (picks.length > 0) {
		const byId = new Map(graphNodes().map((n) => [n.id, n]));
		const pickedNodes = picks.map((p) => byId.get(p.id)).filter((n) => n !== undefined);
		const chainLines = chainsForSelection(pickedNodes, stores.graphStore.readChains()).map((c) =>
			formatChainLine(c, Object.fromEntries(byId)),
		);
		stores.chatStore.saveMessages(chat.id, [newGraphContextMessage(picks, chainLines)]);
	}
	// Study: the teacher's first turn starts by itself, through the same queued wake the probe handoff uses.
	// With its plan ready it starts on the plan; without one it waits for the planner when the work is not due within hours
	// (lesson-plan/triggers.ts startWithPlan), and never starts silently without one.
	if (study) {
		const lessonId = typeof body.lesson === "string" ? body.lesson : study.next;
		const lesson = study.lessons.find((l) => l.id === lessonId);
		const queue = (steer: ReturnType<typeof buildLessonStartSteer>) => void deliverJobResult(steer).catch((err) => console.error(`[chat ${chat.id}] lesson start queueing failed:`, err));
		if (!lesson || kind === "practice") queue(buildLessonStartSteer(chat.id));
		else {
			// A failed or slow companion read only drops the hours-left hint; the lesson still starts (5 s cap).
			const input = await Promise.race([companionInput().catch(() => undefined), new Promise<undefined>((r) => setTimeout(() => r(undefined), 5000).unref?.())]);
			startWithPlan({
				chatId: chat.id, course: study.slug, lesson: lesson.id, kind: "course", title: lesson.title,
				...(input ? { hoursLeft: hoursLeftFor(input, [], sfTarget.taskId as string | undefined, (sfTarget.course as string | undefined) ?? studyflowCodeOf(study), [lesson.title]) } : {}),
				startText: (carry) => lessonStartText(carry), attach: (rb) => attachPlan(chat.id, study.slug, lesson.id, rb), queue,
			});
		}
	}
	return Response.json({ id: chat.id, title: chat.title });
}
