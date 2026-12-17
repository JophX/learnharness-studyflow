import { readRunbookIndex } from "@/src/store/runbooks";
import { prepareLesson } from "@/src/server/lesson-plan/triggers";
import { lessonIdForTopic } from "@/src/core/runbook-shape";

export const dynamic = "force-dynamic";

const valid = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9][a-z0-9_-]*$/i.test(s);

/** Where a lesson's plan stands: its index entry (status, input key, time). */
export async function GET(req: Request) {
	const q = new URL(req.url).searchParams;
	const course = q.get("course");
	if (!valid(course)) return Response.json({ error: "A course is needed." }, { status: 400 });
	const lesson = q.get("lesson") ?? (q.get("topic") ? lessonIdForTopic(q.get("topic")!) : null);
	const index = readRunbookIndex(course);
	return Response.json(lesson ? { lesson, entry: index[lesson] ?? null } : { index });
}

/** "Prepare" a lesson's plan: { course, lesson? | topic, title?, blockMinutes? }. Runs in the background; the page watches GET. */
export async function POST(req: Request) {
	const b = (await req.json().catch(() => ({}))) as { course?: unknown; lesson?: unknown; topic?: unknown; title?: unknown; blockMinutes?: unknown };
	if (!valid(b.course)) return Response.json({ error: "A course is needed." }, { status: 400 });
	if (b.lesson !== undefined && !valid(b.lesson)) return Response.json({ error: "Invalid lesson." }, { status: 400 });
	const topic = typeof b.topic === "string" ? b.topic : undefined;
	if (b.lesson === undefined && !topic) return Response.json({ error: "A lesson or a topic is needed." }, { status: 400 });
	const lesson = (b.lesson as string | undefined) ?? lessonIdForTopic(topic!);
	void prepareLesson({
		course: b.course, lesson, ...(topic ? { topic } : {}), ...(typeof b.title === "string" ? { title: b.title } : {}),
		...(typeof b.blockMinutes === "number" ? { blockMinutes: b.blockMinutes } : {}),
	}).catch((err: unknown) => { console.error("[lessons/prepare] preparing the lesson failed:", err); });
	return Response.json({ running: true, lesson }, { status: 202 });
}
