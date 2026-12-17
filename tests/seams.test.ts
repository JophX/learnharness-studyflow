/**
 * G24 (docs/LESSON_ARCHITECTURE.md 10.7), P3b part 1: one conversation. The carry-in reaches the steer, a usable runbook is
 * attached at the bind, the position is saved when the chat moves on and used on return, a runbook lesson gets no
 * micro-probe and no opening doctrine, no steer text asks to find the level first or to present a plan, and a plain
 * start is a companion chat. Faux data only; run through scripts/test-safe.mjs.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { CompanionInput } from "../src/core/companion.ts";
import type { Runbook } from "../src/core/contracts/runbook.ts";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-seams-"));
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { startStudying } = await import("../src/server/start-studying.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { writeCourse } = await import("../src/store/folders.ts");
const { writeRunbook, readResume } = await import("../src/store/runbooks.ts");
const { sessionContextFor } = await import("../src/server/context-pack.ts");
const { LESSON_START_TEXT, HANDOFF_TEXT, lessonStartText } = await import("../src/core/contracts/chat.ts");
const { topicStartText, lastLearnerWords } = await import("../src/core/start-studying.ts");
const { POST } = await import("../app/api/chats/route.ts");

const now = new Date(2026, 10, 9, 10, 0);
const input: CompanionInput = { now, connected: true, stale: false, blocks: [], work: [], studied: [], courses: [], recent: [] };
const slug = writeCourse({
	title: "Computer Graphics", goal: "pass", hoursPerDay: 2, why: "x",
	plan: "l1 | OpenGL pipeline | none | 1 | pipeline, shaders | nine floats | Run: a shader\nl2 | Textures | l1 | 2 | textures | sampling | Run: a sampler",
});
const fixture = (): Runbook => ({ ...(JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8")) as Runbook), key: `${slug}/l1` });
writeRunbook(fixture());

const queued: { id: string; content?: unknown }[] = [];
const queue = (s: { id: string; content?: unknown }) => void queued.push(s);
const bind = (chatId: string, spec: Parameters<typeof startStudying>[1]) => startStudying(chatId, spec, input, queue as never);
const user = (text: string) => ({ id: `u_${Math.random()}`, role: "user" as const, content: text, timestamp: Date.now() });
const asst = (text: string) => ({ id: `a_${Math.random()}`, role: "assistant" as const, content: [{ type: "text", text }], timestamp: Date.now() });
/** The record the way the handler builds the session context: the persisted messages plus this turn's input (the start steer). */
const asHandler = (chatId: string) => ({ ...chatStore.getChat(chatId)!, messages: [...chatStore.getChat(chatId)!.messages, queued.at(-1)] as never });
const companionChat = (said: string) => {
	const c = chatStore.createChat("Talk", "companion");
	chatStore.saveMessages(c.id, [user("what is due this week?"), asst("The CG report on Friday."), user(said), asst("")] as never);
	return c;
};

describe("the carry-in", () => {
	it("takes the learner's last typed words, one line, at most 300 characters", () => {
		assert.equal(lastLearnerWords([user("first"), asst("x"), user("  lets   continue\nwith ros ")] as never), "lets continue with ros");
		assert.equal(lastLearnerWords([user("a".repeat(500))] as never)!.length, 300);
		assert.equal(lastLearnerWords([asst("only me")] as never), undefined);
	});
	it("reaches the steer of a lesson and of a topic", () => {
		const a = companionChat("ok lets continue with the pipeline");
		assert.ok("text" in bind(a.id, { course: slug, lesson: "l1" }));
		assert.match(String(queued.at(-1)!.content), /«ok lets continue with the pipeline»/);
		const b = companionChat("why does best effort drop scans?");
		assert.ok("text" in bind(b.id, { topic: "QoS" }));
		assert.match(String(queued.at(-1)!.content), /«why does best effort drop scans\?»/);
	});
});

describe("the runbook at the bind, its resume, and the context", () => {
	it("a usable runbook is attached at the bind; a lesson with none starts without one", () => {
		const c = companionChat("lets do the pipeline");
		assert.ok("text" in bind(c.id, { course: slug, lesson: "l1" }));
		const st = chatStore.getChat(c.id)!.runbook;
		assert.equal(st?.key, `${slug}/l1`);
		assert.equal(st?.at, "s1");
		const d = companionChat("lets do textures");
		assert.ok("text" in bind(d.id, { course: slug, lesson: "l2" }));
		assert.equal(chatStore.getChat(d.id)!.runbook, undefined);
	});
	it("a runbook lesson composes no opening doctrine and no map-building frame", async () => {
		const withRb = companionChat("lets do the pipeline");
		bind(withRb.id, { course: slug, lesson: "l1" });
		const ctx = (await sessionContextFor(asHandler(withRb.id), withRb.id, [], now)) ?? "";
		assert.match(ctx, /The lesson plan: teach from it/);
		assert.match(ctx, /^OPENING \(the plan's way in/m, "the card is still the opening: the companion talk before the start does not count as the teacher speaking");
		assert.doesNotMatch(ctx, /orient on the big picture/i);
		assert.doesNotMatch(ctx, /call `plan_init` with a small map|mark it `doing` with `course_mark`/, "the folder frame does not tell a runbook lesson to build a map");
		const without = companionChat("lets do textures");
		bind(without.id, { course: slug, lesson: "l2" });
		const ctx2 = (await sessionContextFor(chatStore.getChat(without.id)!, without.id, [], now)) ?? "";
		assert.doesNotMatch(ctx2, /The lesson plan: teach from it/);
	});
	it("the plan's opening reaches the teacher on a lesson's first turn, and not on the second", async () => {
		const c = companionChat("lets do the pipeline");
		bind(c.id, { course: slug, lesson: "l1" });
		// Persisted record alone (the start steer is not in it yet): the companion turns before must not make the lesson look opened.
		const first = (await sessionContextFor(asHandler(c.id), c.id, [], now)) ?? "";
		assert.match(first, /^OPENING \(the plan's way in/m);
		assert.match(first, /SAY: /);
		// After the teacher has spoken in the lesson, the card is the open step, not the opening.
		const after = { ...asHandler(c.id), messages: [...asHandler(c.id).messages, asst("Here is something to try."), user("ok")] as never };
		const second = (await sessionContextFor(after, c.id, [], now)) ?? "";
		assert.doesNotMatch(second, /^OPENING \(/m);
		assert.match(second, /^Now: s1 "/m);
	});
	it("the step card prints each lab in the form lab_open takes (labId, scenario)", async () => {
		const rb = fixture();
		const lab = rb.steps.map((s) => s.show?.lab).find(Boolean);
		if (!lab) return;
		const { stepCard, initialRunbookState } = await import("../src/server/runbook-context.ts");
		const st = initialRunbookState(rb);
		const stepWithLab = rb.steps.find((s) => s.show?.lab)!;
		const card = stepCard(rb, { ...st, at: stepWithLab.id });
		assert.ok(card.includes(`labId "${stepWithLab.show!.lab!.id}"`), card);
		if (stepWithLab.show!.lab!.scenario) assert.ok(card.includes(`scenario "${stepWithLab.show!.lab!.scenario}"`));
	});
	it("resume is saved on rebind and used on return", () => {
		const c = companionChat("lets do the pipeline");
		bind(c.id, { course: slug, lesson: "l1" });
		chatStore.patchChat(c.id, { runbook: { ...chatStore.getChat(c.id)!.runbook!, at: "s2", done: ["s1"] } });
		assert.ok("text" in bind(c.id, { course: slug, lesson: "l2" })); // enough, let's do textures instead
		assert.equal(chatStore.getChat(c.id)!.runbook, undefined);
		assert.equal(readResume(slug, "l1")?.at, "s2");
		assert.ok("text" in bind(c.id, { course: slug, lesson: "l1" })); // back to the pipeline later
		const back = chatStore.getChat(c.id)!.runbook!;
		assert.equal(back.at, "s2");
		assert.ok(back.done.includes("s1") && back.done.includes("opening"));
	});
});

describe("the steer texts", () => {
	const texts = [LESSON_START_TEXT, lessonStartText("x"), topicStartText("caches", true), topicStartText("caches", false, "y"), HANDOFF_TEXT];
	it("none asks to find the level first, to present a plan, or to ask about the learner", () => {
		for (const t of texts) {
			assert.doesNotMatch(t, /before you teach|plan_init|present the plan|accept it or ask|ONE open question|first contact|where I stand\?/i, t);
		}
	});
	it("the lesson texts forbid announcing and ask for the plan's opening", () => {
		for (const t of [LESSON_START_TEXT, lessonStartText("x"), topicStartText("caches", true)]) {
			assert.match(t, /Never announce a lesson, a plan or a map/);
			assert.match(t, /lesson plan in your context, use its opening/);
		}
		assert.match(HANDOFF_TEXT, /Never present a plan/);
	});
});

describe("a plain start", () => {
	const post = (body: Record<string, unknown>) => POST(new Request("http://test/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
	it("is a companion chat; a kind, purpose or folder keeps its own path", async () => {
		const plain = (await (await post({ title: "teach me spatial locality" })).json()) as { id: string };
		assert.equal(chatStore.getChat(plain.id)!.kind, "companion");
		const practice = (await (await post({ title: "x", kind: "practice" })).json()) as { id: string };
		assert.equal(chatStore.getChat(practice.id)!.kind, "practice");
		const folderChat = (await (await post({ title: "x", folder: slug })).json()) as { id: string };
		assert.notEqual(chatStore.getChat(folderChat.id)!.kind, "companion");
	});
});

describe("the lesson start never narrates continuity or claims what the learner knows (9 Nov, SM-02)", () => {
	it("says so in every start text that carries the learner's words", () => {
		for (const t of [lessonStartText("ok lets continue with ros"), topicStartText("ros", true, "ok lets continue with ros")]) {
			assert.match(t, /Never say you are continuing or picking up/);
			assert.match(t, /never say what I already know/);
		}
	});
});

describe("a catch-up link's calendar id stays in the href (9 Nov, SM-02)", () => {
	it("an app link shows only its label: no title, tooltip or aria-label carries the target", async () => {
		const fs = await import("node:fs");
		const src = fs.readFileSync("components/md-blocks.tsx", "utf8");
		const line = src.split("\n").find((l) => l.includes('data-testid="app-link"'))!;
		assert.ok(line, "the app-link branch exists");
		assert.ok(!/title=|aria-label=|\{\.\.\.rest\}/.test(line), line);
		assert.match(line, /\{children\}/);
	});
});
