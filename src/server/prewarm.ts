/**
 * Boot warm-up: the first request after a start paid ~6 s of synchronous CPU for the one-time concept extraction
 * (rawLibraryConcepts; now also kept on disk across restarts). Doing it once, after the server already listens, makes the first page load fast.
 * StudyFlow's day and what is studied now are fetched the same way, so /api/studyflow and /api/studyflow/now find their caches filled.
 * Safe to call any number of times (one run), and never throws.
 */
import { conceptMap } from "./library.ts";
import { buildConceptMap } from "./concept-map.ts";
import { studyflowToday, readStudyNow } from "./studyflow.ts";
import { prewarmCourseFacts } from "./course-facts.ts";

let started: Promise<void> | null = null;

/** The same server calls the two StudyFlow routes make, so their (globalThis) caches are filled. StudyFlow may be offline: errors are logged. */
export function prewarmStudyflow(deps: { today?: (force: boolean) => Promise<unknown>; now?: () => Promise<unknown>; courses?: () => Promise<unknown> } = {}): Promise<void> {
	const today = deps.today ?? ((force) => studyflowToday(force));
	const now = deps.now ?? (() => readStudyNow());
	// Every linked course's passports (the Next step card), read once so the first course page answers from memory.
	const courses = deps.courses ?? (() => prewarmCourseFacts());
	return Promise.allSettled([
		Promise.resolve().then(() => today(false)),
		Promise.resolve().then(() => now()),
		Promise.resolve().then(() => courses()),
	]).then((results) => {
		for (const r of results) if (r.status === "rejected") console.error("[prewarm] studyflow failed (ignored):", r.reason);
	});
}

export function prewarmServer(delayMs = 1500): Promise<void> {
	started ??= new Promise<void>((resolve) => {
		const timer = setTimeout(() => {
			try { conceptMap(); } catch (e) { console.error("[prewarm] failed (ignored):", e); }
			// The Concepts page's map (tree, layout cache, links) too, so its first request finds everything built.
			// StudyFlow's day runs alongside: it waits on the network, not the CPU.
			Promise.allSettled([
				buildConceptMap().catch((e) => console.error("[prewarm] map failed (ignored):", e)),
				prewarmStudyflow(),
			]).finally(resolve);
		}, delayMs);
		timer.unref?.();
	});
	return started;
}
