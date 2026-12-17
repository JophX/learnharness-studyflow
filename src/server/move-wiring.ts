/**
 * The move tools' wiring for one chat (agent/tools/moves.ts): the course map, and the scoped probe_next whose stop fits the plan for
 * what comes next to what they showed (lesson-plan/triggers.ts planFromEvidence). Everything is read fresh from the record per call.
 */
import type { MoveWiring } from "../agent/tools/moves.ts";
import type { CourseMapContext } from "../agent/tools/course-map.ts";
import { lastLearnerWords } from "../core/start-studying.ts";
import { chatStore } from "../store/chats.ts";
import { findCourse } from "./companion.ts";
import { courseMapRead, nextScope } from "./opening-facts.ts";

export function courseMapWiring(chatId: string): CourseMapContext {
	return {
		read: (course) => {
			const rec = chatStore.getChat(chatId);
			if (!rec) return { error: "This conversation is gone." };
			return courseMapRead(rec, course, chatStore.listChats(), chatStore.getChat);
		},
		lastWords: () => lastLearnerWords(chatStore.getChat(chatId)?.messages ?? []),
	};
}

export function moveWiring(chatId: string, opts: { examDate?: (slug: string, date: string) => Promise<unknown> } = {}): MoveWiring {
	const rec = chatStore.getChat(chatId);
	return {
		courseMap: courseMapWiring(chatId),
		probeNext: {
			...(rec?.folder && rec.folder !== "mixed-review" ? { folder: rec.folder } : {}),
			scope: (slug) => { const r = chatStore.getChat(chatId); return r ? nextScope(r, slug) : []; },
			onDecision: () => { void import("./lesson-plan/triggers.ts").then((m) => m.planFromEvidence(chatId)).catch(() => undefined); },
			resolveCourse: (name) => findCourse(name)?.slug,
			ladder: (slug) => import("./learner-model.ts").then((m) => m.modelLadderFor(slug, chatStore.listChats())),
			keepRelated: (slug, items, related) => import("./learner-model.ts").then((m) => m.keepRelated(slug, items, related, chatStore.listChats())),
			sessions: () => chatStore.listChats(),
			messages: () => chatStore.getChat(chatId)?.messages ?? [],
			...(opts.examDate ? { examDate: opts.examDate } : {}),
		},
	};
}
