import { createTopicCourse } from "@/src/server/course-setup/topic-course";
import { studyflowPort } from "@/src/server/studyflow";

export const dynamic = "force-dynamic";

/** New course from a topic: the folder is made and its lesson plan starts being written; the page it returns watches the planning. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { topic?: unknown } | null;
	const topic = typeof body?.topic === "string" ? body.topic : "";
	if (!topic.trim()) return Response.json({ error: "Say what you want to learn first." }, { status: 400 });
	const made = createTopicCourse(topic, { studyflow: studyflowPort() });
	if (!made.ok) return Response.json({ error: made.error }, { status: 500 });
	return Response.json({ slug: made.slug, title: made.title, started: made.started, existed: made.existed });
}
