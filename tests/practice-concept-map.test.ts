/**
 * PRACTICE IN A COURSE (board 22d): the practice session context carries the course's concept map, so the
 * teacher no longer says "Map is empty" while the course has hundreds of concepts; a problem may be tagged with
 * a concept name; a session with no folder or no concepts gets no block.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-map-"));
process.env.LH_DATA_DIR = DATA;

const { writeCourse } = await import("../src/store/folders.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { sessionContextFor, practiceConceptsFor } = await import("../src/server/context-pack.ts");
const { setStudyflowReader } = await import("../src/server/session-brief.ts");
const { conceptNodes, folderConcepts, practiceConceptBlock } = await import("../src/core/practice-concepts.ts");
const { createPracticeGate, problemTool } = await import("../src/agent/tools/practice.ts");

describe("practice context carries the course's concept map", () => {
	let chatId = "";
	let plainId = "";
	before(() => {
		const slug = writeCourse({
			title: "Performance", goal: "pass", hoursPerDay: 2, why: "x",
			plan: "l1 | Caches | none | 2 | cache line, spatial locality | lines | Run: a stride sweep\nl2 | Virtual memory | l1 | 2 | tlb, page table | translate | Data: a table",
		});
		const chat = chatStore.createChat("Practice: Performance", "practice");
		chatId = chat.id;
		chatStore.setFolder(chatId, slug);
		plainId = chatStore.createChat("Practice: nothing", "practice").id;
		setStudyflowReader(async () => ({ connected: true, ok: true, outbox: 0, courses: [], courseFolders: {}, exams: [], blocks: [], work: [] }));
	});
	after(() => {
		setStudyflowReader(null);
		fs.rmSync(DATA, { recursive: true, force: true });
	});

	it("the context names the course's concepts and says the map is not empty", async () => {
		const record = chatStore.getChat(chatId)!;
		const text = await sessionContextFor(record, chatId, chatStore.listChats());
		assert.ok(text);
		assert.match(text, /# The concept map of "Performance": \d+ concepts/);
		for (const name of ["cache line", "spatial locality", "tlb", "page table"]) assert.ok(text.includes(`- ${name} (`), name);
		assert.match(text, /not empty/);
	});

	it("a practice session outside a course, or a teaching session, gets no block", async () => {
		const plain = await sessionContextFor(chatStore.getChat(plainId)!, plainId, chatStore.listChats());
		assert.doesNotMatch(plain ?? "", /concept map of/);
		assert.deepEqual(practiceConceptsFor({ kind: undefined, folder: chatStore.getChat(chatId)!.folder }, chatStore.listChats()), []);
	});

	it("the problem tool accepts a course concept name as target and stores its id", () => {
		const concepts = practiceConceptsFor(chatStore.getChat(chatId)!, chatStore.listChats());
		const gate = createPracticeGate({ chatId, chatStore });
		const tool = problemTool(gate, () => conceptNodes(concepts));
		const prepared = tool.prepareArguments!({ statement: "s", mode: "recall", target: ["TLB"], modelSolution: "m" }) as { target: string[] };
		assert.deepEqual(prepared.target, ["tlb"]);
	});
});

describe("practice concept helpers", () => {
	it("orders studied concepts first and caps the listing but not the target set", () => {
		const index = [
			{ name: "b", state: "planned" as const, folders: ["c"] },
			{ name: "a", state: "planned" as const, folders: ["c"] },
			{ name: "z", state: "shaky" as const, folders: ["c"] },
			{ name: "other", state: "solid" as const, folders: ["d"] },
		];
		const list = folderConcepts(index, "c");
		assert.deepEqual(list.map((c) => c.name), ["z", "a", "b"]);
		const block = practiceConceptBlock("C", list, 2)!;
		assert.match(block, /3 concepts/);
		assert.match(block, /and 1 more/);
		assert.equal(conceptNodes(list).length, 3);
		assert.equal(practiceConceptBlock("C", []), undefined);
	});
});
