/** The task tree: parts under the StudyFlow task, steps to any depth, tried branches, folding, layout. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dueWords, layoutTree, pathToNow, taskTreeView, type TreeLessonNode, type ViewNode } from "../src/core/task-tree.ts";
import { LAB_DETOURS, LAB_LESSON, LAB_WORK, PAPER_DETOURS, PAPER_LESSON, PAPER_WORK } from "./fixtures/task-tree-samples.ts";

const find = (n: ViewNode, id: string): ViewNode | undefined => (n.id === id ? n : n.children.map((c) => find(c, id)).find(Boolean));

describe("task tree view", () => {
	it("puts the task on top, its parts first, and the lesson's steps under the part being worked", () => {
		const v = taskTreeView({ lesson: PAPER_LESSON, work: PAPER_WORK, detours: PAPER_DETOURS });
		assert.equal(v.root.title, "Assignment 2 – Scientific papers (10p)");
		assert.equal(v.root.aside, "Mobile Robots");
		assert.deepEqual(v.root.children.map((c) => c.title), ["Paper selection", "Email the teacher", "Read it", "Present it"]);
		assert.equal(v.root.children[1]!.aside, "by Fri 13 Nov");
		const sel = v.root.children[0]!;
		assert.ok(sel.onPath);
		assert.deepEqual(sel.children.map((c) => c.title), ["Know what's asked", "Choose a topic", "Choose the paper"]);
	});
	it("names where the learner is, what it stands on and what comes after", () => {
		const v = taskTreeView({ lesson: PAPER_LESSON, work: PAPER_WORK });
		assert.equal(v.now.say, "Robots mapping a room");
		assert.equal(v.now.uses, "Robots exploring new places");
		assert.equal(v.now.then, "Planning a path through a maze");
		assert.deepEqual(pathToNow(v.root).map((n) => n.id), ["t-a2", "t-sel", "topic", "check", "c2"]);
	});
	it("derives a finished step from its finished steps, folds it, and shows nothing under a step not yet reached", () => {
		const v = taskTreeView({ lesson: PAPER_LESSON, work: PAPER_WORK });
		const asked = find(v.root, "asked")!;
		assert.equal(asked.state, "done");
		assert.equal(asked.fold, true);
		assert.equal(find(v.root, "topic")!.state, "ahead");
		assert.equal(find(v.root, "topic")!.onPath, true);
		assert.equal(find(v.root, "paper")!.children.length, 0);
		assert.equal(find(v.root, "c3")!.state, "ahead");
	});
	it("draws a detour as a tried branch, never as the open step", () => {
		const v = taskTreeView({ lesson: PAPER_LESSON, work: PAPER_WORK, detours: PAPER_DETOURS });
		const where = find(v.root, "where")!;
		assert.equal(where.children.length, 1);
		assert.equal(where.children[0]!.state, "tried");
		assert.equal(where.state, "done");
		assert.equal(v.now.say, "Robots mapping a room");
	});
	it("goes to any depth: four levels under the task", () => {
		const v = taskTreeView({ lesson: LAB_LESSON, work: LAB_WORK, detours: LAB_DETOURS });
		assert.equal(v.root.title, "Lab 2: Tic-tac-toe player");
		assert.deepEqual(pathToNow(v.root).map((n) => n.id), ["t-lab", "never", "all", "reply", "up"]);
		assert.equal(v.now.then, "On your turn, you pick its worst");
		assert.equal(find(v.root, "wins")!.children.map((c) => c.state).sort().join(), "done,tried");
	});
	it("a lesson with no StudyFlow task stands under its own title", () => {
		const v = taskTreeView({ lesson: { title: "Minimax", nodes: LAB_LESSON.nodes } });
		assert.equal(v.root.title, "Minimax");
		assert.equal(v.root.children[0]!.title, "Show the board");
	});
	it("says plainly when everything is done", () => {
		const nodes: TreeLessonNode[] = [{ id: "a", title: "A", status: "done" }, { id: "b", title: "B", status: "done" }];
		const v = taskTreeView({ lesson: { title: "L", nodes } });
		assert.equal(v.now.finished, true);
		assert.equal(v.root.children.every((c) => c.state === "done"), true);
	});
	it("drops skipped steps", () => {
		const nodes: TreeLessonNode[] = [{ id: "a", title: "A", status: "skipped" }, { id: "b", title: "B", status: "now" }];
		const v = taskTreeView({ lesson: { title: "L", nodes } });
		assert.deepEqual(v.root.children.map((c) => c.id), ["b"]);
	});
	it("words a due date", () => {
		assert.equal(dueWords(new Date(2026, 10, 13, 12).getTime()), "by Fri 13 Nov");
		assert.equal(dueWords(null), undefined);
	});
});

describe("task tree layout", () => {
	const view = () => taskTreeView({ lesson: LAB_LESSON, work: LAB_WORK, detours: LAB_DETOURS });
	it("places rows top to bottom, indented by depth, with an edge from every child to its parent", () => {
		const l = layoutTree(view());
		for (let i = 1; i < l.rows.length; i++) assert.ok(l.rows[i]!.y >= l.rows[i - 1]!.y + l.rows[i - 1]!.h);
		assert.equal(l.edges.filter((e) => e.kind !== "merge").length, l.rows.length - 1);
		const deep = l.rows.find((r) => r.node.id === "up")!;
		assert.equal(deep.depth, 4);
		assert.ok(deep.x > l.rows[0]!.x);
		assert.equal(l.now?.node.id, "up");
		assert.ok(l.height > deep.y);
	});
	it("a folded step hides its steps and says how many; clicking it open shows them", () => {
		const closed = layoutTree(view());
		const board = closed.rows.find((r) => r.node.id === "board")!;
		assert.equal(board.folded, true);
		assert.deepEqual(board.hidden, { steps: 2, tried: 0 });
		assert.equal(closed.rows.some((r) => r.node.id === "b1"), false);
		const open = layoutTree(view(), { toggled: new Set(["board"]) });
		assert.equal(open.rows.some((r) => r.node.id === "b1"), true);
	});
	it("a long title takes more lines and more height, and a narrow panel more still", () => {
		const v = view();
		const wide = layoutTree(v, { width: 380 }).rows.find((r) => r.node.id === "up")!;
		const narrow = layoutTree(v, { width: 300 }).rows.find((r) => r.node.id === "up")!;
		assert.ok(wide.lines >= 2);
		assert.ok(narrow.h >= wide.h);
	});
	it("a tried branch gets a dotted edge and a line flowing back into the step it led to", () => {
		const l = layoutTree(view(), { toggled: new Set(["wins"]) });
		assert.ok(l.edges.some((e) => e.kind === "tried"));
	});
});
