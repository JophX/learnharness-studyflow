import { announceStudyNow, checkStudyflowEpoch, readStudyNow } from "@/src/server";

export const dynamic = "force-dynamic";

/** What is being studied right now, in either app, as StudyFlow knows it. */
export async function GET() {
	void checkStudyflowEpoch().catch(() => false); // the poll that shows what runs in StudyFlow also notices a change made there (renames follow it)
	return Response.json({ now: await readStudyNow() });
}

/** The timer here started or is still running: { label, startedMs, course?, taskId?, blockId? }. Or it ended: { stop: true }. */
export async function POST(req: Request) {
	const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
	const text = (k: string) => (typeof b[k] === "string" && b[k] ? { [k]: b[k] as string } : {});
	const ok = b.stop === true || typeof b.label !== "string"
		? await announceStudyNow(null)
		: await announceStudyNow({ label: b.label.slice(0, 200), startedMs: Number(b.startedMs) || Date.now(), ...text("course"), ...text("taskId"), ...text("blockId") });
	return Response.json({ ok });
}
