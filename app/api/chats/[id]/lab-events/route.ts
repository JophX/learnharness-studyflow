// POST /api/chats/[id]/lab-events: the lab frame's batches (docs/LESSON_ARCHITECTURE.md 5.5). The events are stored per
// chat for the lab trace; a gate answer is graded when the spec settles it and recorded as evidence. The route never starts
// a turn: it answers { wake: true } when the batch holds a gate answer, and the frame then sends that one answer as the
// learner's message. Steps, toggles and sliders ride into the teacher's next turn through the trace and wake nothing.
import { MAX_BATCH_BYTES, hasGateAnswer, parseLabEventBatch } from "@/src/core/contracts/lab-events";
import { getChat } from "@/src/server";
import { recordGateEvidence } from "@/src/server/lab-events";
import { appendLabEvents } from "@/src/store/lab-events";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "unknown chat" }, { status: 404 });
	const text = await request.text();
	if (text.length > MAX_BATCH_BYTES) return Response.json({ error: "batch too large" }, { status: 413 });
	let body: unknown;
	try { body = JSON.parse(text); } catch { return Response.json({ error: "invalid JSON" }, { status: 400 }); }
	const batch = parseLabEventBatch(body);
	if (!batch) return Response.json({ error: "expected { events: [...] }" }, { status: 400 });
	if (!appendLabEvents(id, batch.events)) return Response.json({ error: "bad chat id" }, { status: 400 });
	const graded = recordGateEvidence(chat, batch.events);
	return Response.json({ stored: batch.events.length, dropped: batch.dropped, graded, wake: hasGateAnswer(batch.events) });
}
