/** The tutor's create_course (12 Nov: "make a course on this" must work mid-study, and the reply links to it). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { companionTools } from "../src/agent/tools/companion.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-cc-"));
process.env.LH_DATA_DIR = DATA;
const { createCourseFromChat } = await import("../src/server/course-setup/topic-course.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));
const base = { calendar: async () => "", course: async () => "", concept: () => "", link: async () => ({ markdown: "[x](/review)" }) };
const run = (tools: ReturnType<typeof companionTools>, args: object) => tools.create_course!.execute("t1", args as never, undefined as never) as Promise<{ content: { text: string }[] }>;

test("create_course is offered only when the server can make a course, and passes the topic and the learner's words on", async () => {
	assert.equal(companionTools(base).create_course, undefined);
	const seen: unknown[] = [];
	const tools = companionTools({ ...base, createCourse: async (spec) => { seen.push(spec); return { text: "Created. Link: [Ray tracing](/folder/ray-tracing)" }; } });
	const out = await run(tools, { topic: "Ray tracing", focus: "I got stuck on how reflections are computed" });
	assert.deepEqual(seen, [{ topic: "Ray tracing", focus: "I got stuck on how reflections are computed" }]);
	assert.match(out.content[0]!.text, /\/folder\/ray-tracing/);
});

test("a failure reaches the tutor in plain words, not as silence", async () => {
	const tools = companionTools({ ...base, createCourse: async () => ({ error: "The course could not be created: disk full" }) });
	const out = await run(tools, { topic: "X" }).catch((e: Error) => ({ content: [{ text: e.message }] }));
	assert.match(out.content[0]!.text, /disk full/);
});

test("the server side makes the course, seeds the goal from the chat, and returns the link", () => {
	const stopped = { studyflow: {} as never, stages: { roles: async () => { throw new Error("stop here"); } } } as never;
	const r = createCourseFromChat("Cache misses", { topic: "Cache locality", focus: "why row-major matters" }, stopped);
	assert.ok("text" in r);
	assert.match(r.text, /\[Cache locality\]\(\/folder\/cache-locality\)/);
	const none = createCourseFromChat("c", { topic: "   " }, stopped);
	assert.ok("error" in none && /what you want to learn/i.test(none.error));
});

test("no prompt sends the learner to a sidebar button for a course any more", () => {
	for (const mode of ["companion", "teacher"] as const) assert.doesNotMatch(composeInstructions(mode), /press \+ Course/i, mode);
});
