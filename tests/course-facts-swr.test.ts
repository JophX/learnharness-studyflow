/**
 * The course page's StudyFlow side answers at once from the last passports (kept on disk), while the slow get_passports is read in
 * the background: stale-while-revalidate, as studyflowToday. Only a course never read waits; prewarm reads every linked course once.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-facts-swr-"));
process.env.LH_DATA_DIR = DATA;
const SLOW_MS = 700;
const reads: string[] = [];
const server = http.createServer((req, res) => {
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		res.setHeader("content-type", "application/json");
		if (req.method === "POST") {
			const { action, params } = JSON.parse(body) as { action: string; params: { courseId?: string } };
			if (action === "get_passports") {
				reads.push(String(params.courseId));
				return void setTimeout(() => res.end(JSON.stringify({ status: "ok", passports: [] })), SLOW_MS);
			}
			return void res.end(JSON.stringify({ status: "ok", dataEpoch: "1" }));
		}
		const action = new URL(req.url ?? "", "http://x").searchParams.get("action");
		res.end(JSON.stringify(action === "get_cockpit_state" ? { dayStream: [], openTasks: [], flightPlan: [], containers: [] } : action === "data_epoch" ? { status: "ok", dataEpoch: "1" } : { courses: ["CG", "AI"] }));
	});
});
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(DATA, { recursive: true, force: true }); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("course facts, stale while revalidate", () => {
	it("the first read waits; later reads answer at once, even after a StudyFlow change, and refresh in the background", async () => {
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		const sf = await import("../src/server/studyflow.ts");
		const { ensureFolder, updateFolderMeta } = await import("../src/store/folders.ts");
		const { courseState, prewarmCourseFacts } = await import("../src/server/course-facts.ts");
		sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/exec` });
		const cg = ensureFolder("CG");
		updateFolderMeta(cg, { studyflowCourse: "CG", studyflowCode: "CG" });
		const ai = ensureFolder("AI");
		updateFolderMeta(ai, { studyflowCourse: "AI", studyflowCode: "AI" });

		let t = Date.now();
		const first = await courseState(cg, []);
		assert.ok(Date.now() - t >= SLOW_MS - 50, "a course never read waits for StudyFlow");
		assert.equal(first!.facts.link, "linked");
		assert.equal(reads.length, 1);
		assert.ok(fs.existsSync(path.join(DATA, "studyflow", "course-facts.json")), "kept on disk for the next server start");

		// A StudyFlow change (or any write of ours) drops the generation: the kept answer is stale, but still answers at once.
		sf.dropStudyflowCaches();
		t = Date.now();
		const second = await courseState(cg, []);
		assert.ok(Date.now() - t < 300, `warm answer took ${Date.now() - t} ms`);
		assert.equal(second!.facts.link, "linked");
		await sleep(SLOW_MS + 400);
		assert.equal(reads.length, 2, "one background refresh ran, once");

		// Many reads while it is fresh and while one refresh runs: still one read each.
		sf.dropStudyflowCaches();
		await Promise.all([courseState(cg, []), courseState(cg, []), courseState(cg, [])]);
		await sleep(SLOW_MS + 400);
		assert.equal(reads.length, 3);

		// Prewarm: every linked course once (CG is fresh and shares nothing in flight; AI was never read).
		sf.dropStudyflowCaches();
		await prewarmCourseFacts();
		assert.deepEqual(reads.slice(3).sort(), ["AI", "CG"]);
		t = Date.now();
		await courseState(ai, []);
		assert.ok(Date.now() - t < 300, "AI answers from the prewarm");
	});
});

describe("the assistant sees the course as its page shows it (F-C-03)", () => {
	it("every fact the page shows is in the assistant's course block, from the one courseView", async () => {
		const { courseFactsLines } = await import("../src/server/course-facts.ts");
		const { courseView } = await import("../src/core/course-state.ts");
		const facts = { link: "linked", sfPlan: "parts-with-progress", sitting: "resit-upcoming", history: "failed-before", material: "none", knowledge: "unknown", appPlan: "none", time: "plenty", setup: "idle", walk: "idle" } as const;
		const context = { slug: "ai", title: "AI", dateText: "11 Dec", attempt: 2, awaiting: { what: "Written exam", dateText: "23 Oct", sat: true }, passed: ["MA1"], unpassed: ["MA2", "MA3", "MA4"], partsTotal: 4, openWork: 0 };
		const view = courseView(facts, context);
		const block = courseFactsLines({ facts, context, view }).join("\n");
		assert.ok(view.factsLine && block.includes(view.factsLine), "the page's facts line, word for word");
		if (view.goal) assert.ok(block.includes(view.goal), "the page's goal");
		assert.ok(!block.includes(view.primary.label) && !/page offers/i.test(block), "the page's buttons are not facts: the model would answer with one");
		assert.match(block, /1 of 4/);
		for (const p of context.unpassed) assert.ok(block.includes(p));
		assert.match(block, /Written exam, sat 23 Oct; the result is not in StudyFlow yet/);
		assert.match(block, /no files in the folder yet; no lesson plan here yet/);
	});
	it("open tasks come with their due dates, so a deadline question has an answer", async () => {
		const { courseFactsLines } = await import("../src/server/course-facts.ts");
		const { courseView } = await import("../src/core/course-state.ts");
		const facts = { link: "linked", sfPlan: "none", sitting: "none", history: "first-time", material: "none", knowledge: "unknown", appPlan: "none", time: "plenty", setup: "idle", walk: "idle" } as const;
		const context = { slug: "mb", title: "MB", openWork: 2, openTasks: [{ title: "Assignment 2: Paper selection", dateText: "Fri 13 Nov" }, { title: "Assignment 1", dateText: "Sat 28 Nov" }] };
		const block = courseFactsLines({ facts, context, view: courseView(facts, context) }).join(String.fromCharCode(10));
		assert.match(block, /Open assignments in StudyFlow: 2: Assignment 2: Paper selection, due Fri 13 Nov; Assignment 1, due Sat 28 Nov\./);
	});
	it("every folder chat and every course_info read carries it", () => {
		const handler = fs.readFileSync("src/server/chat-handler.ts", "utf8");
		assert.match(handler, /courseFactsBlock\(record\.folder!\)/);
		assert.equal((handler.match(/course: async \(name\) => withCourseFacts\(/g) ?? []).length, 2);
	});
});
