/** /api/next answers from StudyFlow's last read; while a fresh read is on its way (pending/stale) ask again a few times. */
export const NEXT_MAX_TRIES = 4;
export const NEXT_RETRY_MS = 7000;

export function shouldRefetchNext(body: { stale?: boolean; pending?: boolean } | undefined, tries: number, max = NEXT_MAX_TRIES): boolean {
	return Boolean(body && (body.stale || body.pending)) && tries < max;
}
