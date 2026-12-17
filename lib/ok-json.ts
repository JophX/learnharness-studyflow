/**
 * A page's GET loader reads the body only when the server said OK. A 500 body is an error object, and parsing it as the data turns a
 * failed load into a believable empty state ("Nothing yet"). Use this in every `.then(...)` after a page-level `fetch`, and show a
 * load failure with Retry from the `.catch`. Guarded by tests/page-loaders-guard.test.ts (G-18).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function okJson<T = any>(res: Response): Promise<T> {
	if (!res.ok) throw new Error(`The server answered ${res.status}`);
	return (await res.json()) as T;
}
