/** Test fixtures that want one concept across courses: record the homonym verdict "same" for every name shared by two courses (an unjudged shared name is course-local). */
import { getDoc, rawLibraryConcepts } from "../src/store/library.ts";
import { recordCuration } from "../src/store/concept-curation.ts";

export function judgeSharedSame(): number {
	const names = rawLibraryConcepts().concepts
		.filter((c) => new Set(c.docs.map((d) => getDoc(d.doc)?.folder).filter(Boolean)).size >= 2)
		.map((c) => c.name);
	recordCuration(names.map((name) => ({ kind: "homonym" as const, name, same: true })));
	return names.length;
}
