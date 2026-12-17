import { chosenEmbedder, planConceptCuration, plannedConceptEmbeds, runConceptCuration, type CurationMode } from "@/src/server";

export const dynamic = "force-dynamic";

const MODES: CurationMode[] = ["gloss", "english", "quality", "rename", "homonyms", "dedupe", "embed", "tree", "links"];

/**
 * Concept curation with the cheap model: { mode: "quality" | "rename" | "homonyms" | "dedupe" | "embed" | "tree" | "links", dryRun?: boolean, limit?: number }.
 * A dry run only counts the prompts (and the model role they would use), so a run can be sized first.
 */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { mode?: unknown; dryRun?: unknown; limit?: unknown; rebuild?: unknown };
	if (!MODES.includes(body.mode as CurationMode)) return Response.json({ error: `mode is one of ${MODES.join(", ")}.` }, { status: 400 });
	const mode = body.mode as CurationMode;
	if (body.dryRun !== false) {
		if (mode === "embed") {
			const model = chosenEmbedder().model;
			return Response.json({ mode, dryRun: true, texts: plannedConceptEmbeds(model), model });
		}
		return Response.json({ mode, dryRun: true, prompts: planConceptCuration(mode, body.rebuild === true).length, model: "cheap model, session role explorer" });
	}
	const limit = typeof body.limit === "number" && body.limit > 0 ? Math.floor(body.limit) : undefined;
	try {
		return Response.json({ dryRun: false, ...(await runConceptCuration(mode, { ...(limit ? { limit } : {}), ...(body.rebuild === true ? { rebuild: true } : {}) })) });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
	}
}
