/** Whether the composer may send. A pending question never blocks a free message (class C14 "boxed in", 9 Nov 2026,
 *  F-D-04): the server folds the message into the dangling question as an interrupted answer, in the lesson page and
 *  in the dock alike. The dock and the composer are both on screen while a question waits; only compaction (the
 *  server's mutex) and an active practice problem still own the input. */
export function composerSendAllowed(s: {
	pending: boolean;
	pageMode: boolean;
	activeProblem: boolean;
	compacting: boolean;
}): boolean {
	return !s.activeProblem && !s.compacting;
}
