/**
 * Today's "Study next" never waits for StudyFlow (Apps Script, about 7 s a read; 19b). A local server stands in for it
 * and answers after 1.5 s: the route's function must come back well before that, with the last read (stale) or
 * "pending", and a refresh must land in the background and fill the next answer.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it, mock } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-next-quick-"));
process.env.LH_DATA_DIR = DATA;
const DELAY = 1500;
let hits = 0;
const blockAt = new Date(); blockAt.setHours(23, 0, 0, 0);
const server = http.createServer((req, res) => {
	hits++;
	const action = new URL(req.url ?? "", "http://x").searchParams.get("action");
	const body = action === "get_cockpit_state"
		? { dayStream: [{ id: "b1", title: "Lecture", course: "LA1", startMs: blockAt.getTime(), endMs: blockAt.getTime() + 3_600_000, type: "lecture" }], openTasks: [], flightPlan: [], containers: [] }
		: { courses: ["LA1"] };
	setTimeout(() => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); }, DELAY);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const { saveStudyflowSettings } = await import("../src/server/studyflow.ts");
const { studyNextQuick } = await import("../src/server/study-next.ts");
saveStudyflowSettings({ execUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/exec` });
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(DATA, { recursive: true, force: true }); });

const seen = async (n: number) => { for (let i = 0; i < 50 && hits <= n; i++) await new Promise((x) => setTimeout(x, 20)); return hits > n; };
const timed = async () => { const t = performance.now(); const r = await studyNextQuick(6); return { r, ms: performance.now() - t }; };

describe("studyNextQuick (the /api/next route)", () => {
	it("returns at once with 'pending' when StudyFlow has never been read, and starts the read", async () => {
		const { r, ms } = await timed();
		assert.ok(ms < DELAY / 2, `took ${Math.round(ms)} ms: it waited for StudyFlow`);
		assert.deepEqual({ next: r.next, pending: r.pending, stale: r.stale }, { next: [], pending: true, stale: true });
		assert.ok(await seen(0), "the refresh was not started");
	});

	it("the background read lands: a fresh answer, and a snapshot on disk", async () => {
		const until = Date.now() + 10_000;
		let r = await studyNextQuick(6);
		while (r.stale && Date.now() < until) { await new Promise((x) => setTimeout(x, 100)); r = await studyNextQuick(6); }
		assert.equal(r.stale, false);
		assert.equal(r.pending, false);
		assert.ok(fs.existsSync(path.join(DATA, "studyflow", "last-today.json")));
	});

	it("an expired cache answers from the last read, stale, without waiting", async () => {
		const before = hits;
		mock.timers.enable({ apis: ["Date"], now: Date.now() + 200_000 });
		try {
			const { r, ms } = await timed();
			assert.ok(ms < DELAY / 2, `took ${Math.round(ms)} ms: it waited for StudyFlow`);
			assert.equal(r.stale, true);
			assert.equal(r.pending, false);
			assert.ok(await seen(before), "no refresh was started");
		} finally { mock.timers.reset(); }
	});
});
