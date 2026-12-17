import { addFileToSetup, applySetup, checkFinished, createPlan, isRunning, openCheck, runSetup, setupDeps, viewSetup, type SetupOptions } from "@/src/server/course-setup";
import { checkConcluded } from "@/src/store/know-check";
import { getDoc } from "@/src/store/library";

export const dynamic = "force-dynamic";

const deps = setupDeps;
const validFolder = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9-]+$/.test(s);

/** The setup state of a folder: the stages, what it waits for, the plan and the preview. */
export async function GET(req: Request) {
	const folder = new URL(req.url).searchParams.get("folder");
	if (!validFolder(folder)) return Response.json({ error: "A folder is needed." }, { status: 400 });
	// The check is a chat of its own; its end starts the plan by itself (probe_done). Should that have been missed (a restart),
	// a setup still waiting for a check that has concluded carries on here: the learner never comes back to press anything.
	const saved = viewSetup(folder);
	if (saved?.awaiting === "probe" && !isRunning(folder) && checkConcluded(folder)) {
		await checkFinished(folder, deps()).catch(() => undefined); // each stage records its own failure in the setup state, which the page shows
		return Response.json({ state: viewSetup(folder), running: true });
	}
	return Response.json({ state: saved, running: isRunning(folder) });
}

/** start (also resumes) | plan (Create the plan: the check first) | check-open (the check's chat was opened) | apply (the learner's yes) | add-file (a new document in a set-up folder). */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { action?: string; folder?: unknown; docId?: string; chatId?: unknown; options?: SetupOptions };
	if (!validFolder(body.folder)) return Response.json({ error: "A folder is needed." }, { status: 400 });
	const folder = body.folder;
	const options: SetupOptions = {
		...(typeof body.options?.capacityMin === "number" ? { capacityMin: body.options.capacityMin } : {}),
		...(typeof body.options?.goal === "string" ? { goal: body.options.goal } : {}),
		...(body.options?.skipProbe ? { skipProbe: true } : {}),
	};
	try {
		if (body.action === "apply") return Response.json({ state: await applySetup(folder, deps()) });
		if (body.action === "plan") return Response.json({ ...createPlan(folder, deps()), state: viewSetup(folder) });
		if (body.action === "check-open") {
			if (typeof body.chatId !== "string" || !/^[A-Za-z0-9_-]+$/.test(body.chatId)) return Response.json({ error: "A chat is needed." }, { status: 400 });
			return Response.json({ state: openCheck(folder, body.chatId) });
		}
		// Started in the background: the page watches the state.
		const started = body.action === "add-file" ? addFileToSetup(folder, body.docId ? getDoc(body.docId)?.role : undefined, deps(), options) : body.action === "start" ? runSetup(folder, deps(), options) : null;
		if (!started) return Response.json({ error: "Unknown action." }, { status: 400 });
		started.catch(() => {}); // same: failures live in the setup state the page polls
		return Response.json({ running: true, state: viewSetup(folder) });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
	}
}
