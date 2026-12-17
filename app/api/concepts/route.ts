import type { ConceptSummary } from "@/src/core";
import { conceptIndex, listChats, listFolders } from "@/src/server";
import { folderConcepts, todayConcepts } from "@/src/server/concept-slim";
import { onGraph } from "@/src/core/concept-visibility";

/** Per course page body, built once per concept index: conceptIndex hands back the same Map until its inputs change, so a visit is a lookup. */
const byIndex = new WeakMap<object, Map<string, string>>();

/** Every concept, with everywhere it appears. `?folder=<slug>` returns only what that course page reads (its concepts without snippets, plus its bridges);
 *  `?today=1` only what Today renders (names, states, courses, bridges). */
export async function GET(req: Request) {
	const index = conceptIndex(listChats());
	const params = new URL(req.url).searchParams, folder = params.get("folder");
	const titleOf = () => { const t = new Map(listFolders().map((f) => [f.slug, f.title])); return (f: string) => t.get(f) ?? f; };
	if (folder && /^[a-z0-9-]+$/.test(folder)) {
		const memo = byIndex.get(index) ?? byIndex.set(index, new Map()).get(index)!;
		const body = memo.get(folder) ?? memo.set(folder, JSON.stringify(folderConcepts([...index.values()], folder, titleOf(), new Set(listFolders().find((f) => f.slug === folder)?.lessons.flatMap((l) => l.concepts) ?? [])))).get(folder)!;
		return new Response(body, { headers: { "content-type": "application/json" } });
	}
	const all: ConceptSummary[] = [...index.values()];
	if (params.get("today")) return Response.json(todayConcepts(all, titleOf()));
	// The Concepts page lists what has substance or keeps coming up (core/concept-visibility.ts); nothing is deleted.
	return Response.json({ concepts: all.filter(onGraph) });
}
