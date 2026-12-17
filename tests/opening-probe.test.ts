/**
 * The opening card reads the plan's FIT (core/opening-facts.ts planFact: was it written on anything they showed?), never a flag set
 * from their words. probeFirst, the companion's frustration flag that switched a code branch, is gone (docs/design/opening-policy.md,
 * item 8): an unfitted plan's way in is material for once their level is known; a fitted one is the way in.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { Runbook } from "../src/core/contracts/runbook.ts";
import { initialRunbookState, stepCard } from "../src/server/runbook-context.ts";
import { openStepIn } from "../src/core/session-state.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-op-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const folders = await import("../src/store/folders.ts");
const T = await import("../src/server/lesson-plan/triggers.ts");
const { chatStore } = await import("../src/store/chats.ts");
after(() => { T.setPlannerForTests(); fs.rmSync(DATA, { recursive: true, force: true }); });

const fixture = (lesson: string, course: string): Runbook => {
	const rb = JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8")) as Runbook;
	return { ...rb, key: `${course}/${lesson}`, course, lesson: { ...rb.lesson, id: lesson } };
};

describe("the opening card follows the plan's fit", () => {
	it("an unfitted plan: its way in is material, not the start, and the next step is pitched at what they show", () => {
		const r = fixture("x", "c");
		const card = stepCard(r, initialRunbookState(r), { opening: true, unfitted: true });
		assert.match(card, /^OPENING \(the plan's way in, prepared before anything was known of their level/m);
		assert.match(card, /pitched at what they show/);
		assert.doesNotMatch(card, /^DO \(/m, "no activity handed over as the start");
		assert.equal(openStepIn(card)?.id, "opening", "the State block still reads the opening");
	});
	it("a fitted plan: its way in as written, with no rule about what may come before it", () => {
		const r = fixture("x", "c");
		const card = stepCard(r, initialRunbookState(r), { opening: true });
		assert.match(card, /^OPENING \(the plan's way in, fitted to what they showed\)/m);
		assert.match(card, /^SAY:/m);
		assert.doesNotMatch(card, /nothing before it|no question about how comfortable|no dates, no list of steps/);
	});
});

describe("no frustration flag anywhere", () => {
	it("start_studying has no probeFirst, the chat record carries none, and the planner gets no start words", () => {
		for (const f of ["src/agent/tools/start-studying.ts", "src/core/contracts/chat.ts", "src/core/start-studying.ts", "src/server/start-studying.ts", "src/server/lesson-plan/triggers.ts", "src/server/lesson-plan/evidence.ts", "src/server/runbook-context.ts", "src/core/ports.ts", "src/store/chats.ts"]) {
			assert.doesNotMatch(fs.readFileSync(f, "utf8"), /probeFirst|startWords/, f);
		}
	});
	it("a lesson with no plan starts at once whatever their words; the plan is asked for once and taken when it lands", async () => {
		const course = folders.ensureFolder("Probe Wait");
		const reqs: unknown[] = [];
		T.setPlannerForTests(async (req) => { reqs.push(req); await new Promise((r) => setTimeout(r, 40)); return { status: "generated", runbook: fixture(req.lesson!, course), attempts: 1 } as never; });
		const chatId = chatStore.createChat("lesson").id;
		chatStore.setFolder(chatId, course);
		chatStore.patchChat(chatId, { lesson: "t-frus" });
		const queued: unknown[] = [];
		T.startWithPlan({
			chatId, course, lesson: "t-frus", kind: "course", title: "ROS", hoursLeft: 100,
			startText: () => "BEGIN", attach: (rb: Runbook) => { chatStore.patchChat(chatId, { runbook: { key: rb.key, version: 1, at: rb.steps[0]!.id, done: ["opening"] } } as never); return true; },
			queue: (x) => void queued.push(x),
		});
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(queued.length, 1, "the first reply is not held for the plan");
		await new Promise((r) => setTimeout(r, 120));
		assert.equal(reqs.length, 1);
		assert.equal(queued.length, 1, "taking the plan said nothing");
	});
});
