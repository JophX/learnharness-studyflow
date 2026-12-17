/** Two lessons as the engine would hold them, with their StudyFlow work: the approved prototype's paper assignment and lab. */
import type { TreeLesson, TreeLessonNode, TreeWork } from "../../src/core/task-tree.ts";

type S = TreeLessonNode["status"];
const n = (id: string, title: string, status: S, parent?: string): TreeLessonNode => ({ id, title, status, ...(parent ? { parent } : {}) });

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();

export const PAPER_WORK: TreeWork[] = [
	{ taskId: "t-a2", course: "Mobile Robots", title: "Assignment 2- Scientific papers (10p)" },
	{ taskId: "t-sel", course: "Mobile Robots", title: "Assignment 2- Scientific papers (10p): Paper selection", dueAtMs: at(2026, 11, 12) },
	{ taskId: "t-mail", course: "Mobile Robots", title: "Assignment 2- Scientific papers (10p): Email the teacher", dueAtMs: at(2026, 11, 13) },
	{ taskId: "t-read", course: "Mobile Robots", title: "Assignment 2- Scientific papers (10p): Read it", dueAtMs: at(2026, 11, 20) },
	{ taskId: "t-pres", course: "Mobile Robots", title: "Assignment 2- Scientific papers (10p): Present it" },
];

export const PAPER_LESSON: TreeLesson = {
	title: "Choosing a paper",
	studyflow: { taskId: "t-sel", course: "Mobile Robots" },
	nodes: [
		n("asked", "Know what's asked", "done"),
		n("asked1", "Read the assignment slide", "done", "asked"),
		n("asked2", "Say it back in one line", "done", "asked"),
		n("topic", "Choose a topic", "now"),
		n("liked", "List what you liked in class", "done", "topic"),
		n("three", "Turn it into three topics", "done", "topic"),
		n("where", "Find where papers live", "done", "topic"),
		n("check", "Check each has a recent paper", "now", "topic"),
		n("c1", "Robots exploring new places", "done", "check"),
		n("c2", "Robots mapping a room", "now", "check"),
		n("c3", "Planning a path through a maze", "next", "check"),
		n("pick", "Pick the one you'd enjoy explaining", "later", "topic"),
		n("paper", "Choose the paper", "later"),
	],
};
export const PAPER_DETOURS = [{ step: "where", note: "Tried YouTube first: videos are not papers" }];

export const LAB_WORK: TreeWork[] = [{ taskId: "t-lab", course: "AI course", title: "Lab 2: Tic-tac-toe player", dueAtMs: at(2026, 11, 23) }];
export const LAB_LESSON: TreeLesson = {
	title: "Lab 2: Tic-tac-toe player",
	studyflow: { taskId: "t-lab", course: "AI course" },
	nodes: [
		n("board", "Show the board", "done"),
		n("b1", "Print a 3x3 board", "done", "board"),
		n("b2", "Take a typed move", "done", "board"),
		n("never", "A computer that never loses", "now"),
		n("any", "Make any legal move", "done", "never"),
		n("wins", "Spot wins and blocks", "done", "never"),
		n("look", "Look one move ahead", "done", "wins"),
		n("all", "Try every move to the end", "now", "never"),
		n("each", "Try each of its moves", "done", "all"),
		n("reply", "Imagine your best reply", "now", "all"),
		n("score", "Score a finished game", "done", "reply"),
		n("up", "Pass the score back up to the move it is choosing", "now", "reply"),
		n("worst", "On your turn, you pick its worst", "next", "reply"),
		n("beat", "Try to beat it", "later", "all"),
		n("bigger", "Bigger boards", "later"),
		n("hand", "Hand it in", "later"),
	],
};
export const LAB_DETOURS = [{ step: "wins", note: "Tried a rule for every case: your fork still beat it" }];
