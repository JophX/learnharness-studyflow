/** Next calls register() once per server start (dev, `next start` and standalone). It must return at once. */
export async function register() {
	if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV === "test") return;
	try {
		const { installCrashLog } = await import("./src/server/crash-log.ts");
		const { PATHS } = await import("./config.ts");
		installCrashLog(PATHS.data);
	} catch (e) { console.error("[crash-log] could not start (ignored):", e); }
	try {
		const { startModelCallSweep } = await import("./src/server/model-call-sweep.ts");
		const { PATHS } = await import("./config.ts");
		startModelCallSweep(PATHS.data);
	} catch (e) { console.error("[model-call-sweep] could not start (ignored):", e); }
	try {
		// The StudyFlow relay's timer: what waits for StudyFlow is sent every minute (nothing is called when nothing waits).
		const { startStudyflowPump } = await import("./src/server/studyflow-pump.ts");
		startStudyflowPump();
	} catch (e) { console.error("[studyflow-pump] could not start (ignored):", e); }
	try {
		// Study time is measured from the conversation: a chat that has gone quiet is credited to StudyFlow once, by itself.
		const { startStudyTimeSweep } = await import("./src/server/study-time.ts");
		startStudyTimeSweep();
	} catch (e) { console.error("[study-time] could not start (ignored):", e); }
	try {
		// A plan a dead server left "preparing" is ended as a failure with its reason (never "preparing" for ever).
		const { sweepInterruptedPlans } = await import("./src/server/lesson-plan/status.ts");
		const n = sweepInterruptedPlans();
		if (n) console.warn(`[lesson-plan] ${n} plan(s) cut off by the last restart were marked failed`);
	} catch (e) { console.error("[lesson-plan sweep] could not run (ignored):", e); }
	try {
		// Material a stopped server left half-read (sorting, the course map, the connections) carries on, one course at a time.
		const { resumeMaterial } = await import("./src/server/material/pipeline.ts");
		resumeMaterial();
	} catch (e) { console.error("[material] could not resume (ignored):", e); }
	try {
		const { prewarmServer } = await import("./src/server/prewarm.ts");
		void prewarmServer(); // background: not awaited, so the server answers meanwhile
	} catch (e) { console.error("[prewarm] could not start (ignored):", e); }
}
