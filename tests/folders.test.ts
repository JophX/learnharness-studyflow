import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isFolderEntryMessage, needsContinuation } from "../src/core/native-messages.ts";
import { legacyFolderEntryMessages } from "./fixtures/legacy-folder-entry.ts";
import { hasProbeDone } from "../src/core/native-messages.ts";
import { courseProblems, parseLessons } from "../src/store/folders.ts";
import { labProblem } from "../src/agent/tools/labs.ts";

describe("parseLessons", () => {
	it("reads plan lines, skips prose, and applies progress", () => {
		const lessons = parseLessons(
			"Plan:\nl1 | Surprise | none | 2 | Surprise, the Loss | -ln p\nl2 | Softmax | l1, l0 | 2 | odds | odds | Run: a | b",
			{ l1: { status: "done", note: "held", chatId: "c1" } },
		);
		assert.equal(lessons.length, 2);
		assert.deepEqual(lessons[0], { id: "l1", title: "Surprise", requires: [], hours: "2", concepts: ["surprise", "loss"], teaches: "-ln p", experience: "", status: "done", note: "held", chatId: "c1" });
		assert.deepEqual(lessons[1]!.requires, ["l1", "l0"]);
		assert.equal(lessons[1]!.teaches, "odds");
		assert.equal(lessons[1]!.experience, "Run: a | b");
		assert.equal(lessons[1]!.status, "todo");
	});
});

describe("parseLessons and math", () => {
	it("keeps norms and absolute values inside a field", () => {
		const [lesson] = parseLessons(String.raw`l2 | Norms | l1 | 1 | norms | $\|A\|_2 = \max \|Ax\|/\|x\|$ and $|\lambda_2/\lambda_1|$ | Sample $\|Qx\|$`);
		assert.equal(lesson!.teaches, String.raw`$\|A\|_2 = \max \|Ax\|/\|x\|$ and $|\lambda_2/\lambda_1|$`);
		assert.equal(lesson!.experience, String.raw`Sample $\|Qx\|$`);
	});
});

describe("an old record's folder-entry pair", () => {
	const seed = legacyFolderEntryMessages("Losses");

	it("is past the probe", () => {
		assert.equal(hasProbeDone(seed), true);
	});

	it("waits for the opening message instead of continuing by itself", () => {
		assert.equal(needsContinuation(seed), false);
	});

	it("marks both seed messages as scaffolding, and nothing else", () => {
		assert.deepEqual(seed.map((m) => isFolderEntryMessage(m as never)), [true, true]);
		assert.equal(isFolderEntryMessage({ role: "assistant", model: "sonnet" }), false);
	});
});

describe("courseProblems", () => {
	const line = (id: string, kind: string) => `${id} | T | none | 1 | c | teach | ${kind}: do it`;
	const notFound = (async () => new Response("", { status: 404 })) as typeof fetch;
	const refused = (async () => new Response("", { status: 403 })) as typeof fetch;

	it("wants at least 3 kinds of experience and not 4 in a row", async () => {
		const same = await courseProblems(["a", "b", "c", "d", "e"].map((i) => line(i, "Run")).join("\n"));
		assert.ok(same.some((p) => p.includes("at least 3 different kinds")));
		assert.ok(same.some((p) => p.includes("all \"Run\"")));
		const page = "a | T | none | 1 | c | teach | Look: https://example.com/x then report";
		const refused = (async () => new Response("", { status: 403 })) as typeof fetch;
		const mixed = await courseProblems([page, line("b", "By hand"), line("c", "Data"), line("d", "Run"), line("e", "Data")].join("\n"), refused);
		assert.deepEqual(mixed, []);
	});

	it("refuses a missing kind or missing concepts", async () => {
		const p = await courseProblems("a | T | none | 1 |  | teach | just do it");
		assert.ok(p.some((x) => x.includes("experience must start")));
		assert.ok(p.some((x) => x.includes("concepts column")));
	});

	it("catches a dead address, but not a site that merely refuses robots", async () => {
		const plan = "a | T | none | 1 | c | teach | Look: https://example.com/x then report";
		assert.ok((await courseProblems(plan, notFound)).some((x) => x.includes("does not exist")));
		assert.deepEqual(await courseProblems(plan, refused), []);
	});

	it("wants one real page, and refuses a Look with no address", async () => {
		const noLook = await courseProblems([line("a", "Run"), line("b", "By hand"), line("c", "Data"), line("d", "Run"), line("e", "Data")].join("\n"));
		assert.ok(noLook.some((x) => x.includes("Look experience")));
		assert.ok((await courseProblems(line("a", "Look"))).some((x) => x.includes("full https")));
	});

	it("refuses a library that is not installed", async () => {
		const plan = "a | T | none | 1 | c | teach | Run: check it with sympy";
		assert.ok((await courseProblems(plan, fetch, "numpy,matplotlib")).some((x) => x.includes("sympy is not installed")));
		assert.deepEqual(await courseProblems(plan, fetch, "numpy,sympy"), []);
	});

	it("catches an absolute path that does not exist", async () => {
		const p = await courseProblems(String.raw`a | T | none | 1 | c | teach | Data: read C:\no\such\file.log and report`);
		assert.ok(p.some((x) => x.includes("does not exist")));
	});
});

describe("labProblem", () => {
	it("allows ordinary numeric code", () => {
		assert.equal(labProblem("import numpy as np\nprint(np.linalg.svd(np.eye(2))[1])"), null);
	});
	it("refuses non-ASCII, running programs, installs, credentials and training", () => {
		for (const code of ["print('\u03c3')", "import subprocess", "import os\nos.remove('x')", "# pip install scipy", "open('auth.json')", "import imitate", "net.fit()"]) {
			assert.notEqual(labProblem(code), null, code);
		}
	});
});

it("only sessions where something is learned feed the knowledge graph", async () => {
	const { recordsLearning } = await import("../src/server/turn-service.ts");
	assert.equal(recordsLearning({ kind: "learn" }), true);
	assert.equal(recordsLearning({ kind: "learn", planner: true }), false, "a course design names what will be taught");
	assert.equal(recordsLearning({ kind: "practice" }), false);
});
