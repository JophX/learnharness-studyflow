/**
 * The IO side of "Study next" (core/study-next.ts): StudyFlow's upcoming items, the concept map, and the moves of the
 * course agendas (server/agenda.ts, folders with a saved plan only), handed to the pure ranking. Reads only.
 */
import { rankInput } from "../core/know-check.ts";
import { comingFrom, studyNextFor, type AgendaMove, type NextIdea } from "../core/study-next.ts";
import { listFolders } from "../store/folders.ts";
import { readPlanFile } from "../store/plans.ts";
import { agendaFor } from "./agenda.ts";
import { conceptMap } from "./library.ts";
import { studyflowQuick, studyflowToday, type StudyflowToday } from "./studyflow.ts";

/** Per course with a plan: the ideas its agenda wants, by the skill's statement (a concept of that name, if there is one). */
async function agendaMoves(slugs: readonly string[], now: Date): Promise<Record<string, AgendaMove[]>> {
	const out: Record<string, AgendaMove[]> = {};
	for (const slug of slugs) {
		const plan = readPlanFile(slug);
		if (!plan) continue;
		try {
			const view = await agendaFor({ folder: slug, title: "Study next" }, { sessions: [], now, log: false });
			if (!view) continue;
			const nameOf = new Map<string, string>(plan.modules.flatMap((m) => m.skills.map((s): [string, string] => [`${slug}:${s.id}`, s.statement.replace(/^can\s+/i, "").toLowerCase()])));
			out[slug] = view.agenda.moves.filter((m) => m.kind === "learn" || m.kind === "repair" || m.kind === "retain").flatMap((m) => m.units.flatMap((u) => nameOf.has(u) ? [{ name: nameOf.get(u)!, why: m.why }] : []));
		} catch { /* an agenda that cannot be built is no reason to lose the list */ }
	}
	return out;
}

export async function studyNextToday(limit = 6, now = new Date()): Promise<NextIdea[]> {
	return studyNextFrom(await studyflowToday(false, now), limit, now);
}

/** The route's version: never waits for StudyFlow. Its last good read answers (stale: a fresh one is on its way); none yet: nothing to rank, pending. */
export async function studyNextQuick(limit = 6, now = new Date()): Promise<{ next: NextIdea[]; stale: boolean; pending: boolean }> {
	const { value, stale } = studyflowQuick(now);
	if (!value) return { next: [], stale, pending: stale };
	return { next: await studyNextFrom(value, limit, now), stale, pending: false };
}

async function studyNextFrom(sf: StudyflowToday, limit: number, now: Date): Promise<NextIdea[]> {
	const folders = listFolders();
	const title = new Map(folders.map((f) => [f.slug, f.title]));
	const coming = comingFrom(sf);
	const moves = await agendaMoves([...new Set(coming.map((c) => c.course))], now);
	const concepts = [...conceptMap().values()].map((c) => ({
		...c, docs: c.docs?.length ?? 0,
		rank: Object.fromEntries((c.folders ?? []).map((f) => { const r = rankInput(c, f); return [f, { docs: r.docs ?? 0, titled: Boolean(r.titled), defined: Boolean(r.defined), ...(r.weight !== undefined ? { weight: r.weight } : {}) }]; })),
	}));
	return studyNextFor({ coming, concepts, titleOf: (f) => title.get(f) ?? f, moves, limit });
}
