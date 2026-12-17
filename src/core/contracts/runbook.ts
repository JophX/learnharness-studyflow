/**
 * The runbook (docs/LESSON_ARCHITECTURE.md 3.4 and 3.5): one lesson, prepared before it is taught. A plan is preparation,
 * not a script (10 Nov review): the goal, the one to three things that are hard for this learner here (`hard`), a move for
 * each step with what a good and a poor result look like, and the facts with their sources. A lab, `say` lines or
 * questions appear only where a hard part needs them, and every step and lab names the hard part it serves (`for`).
 * A planner writes it, the teacher sees one step card at a time (server/runbook-context.ts) and chooses each turn's move
 * from the State block (core/session-state.ts), and a lesson never edits the cached file (RunbookState lives on the chat).
 */

/** The first line of the step card in the teacher's context; a context without it has no lesson plan (teacher-agent.ts). */
export const LESSON_PLAN_HEADING = "# The lesson plan: teach from it";

/** L1 same case · L2 new case · L3 why, a variant, spot the bug · L4 stretch. Plans before prompt version 8 graded their
 *  items by level; new plans do not. Kept for RunbookState and for those plans. */
export type Level = "L1" | "L2" | "L3" | "L4";
export const LEVELS: readonly Level[] = ["L1", "L2", "L3", "L4"];

export type ActivityKind =
	| "lab" // an interactive instrument whose form fits its mechanism (a stepper is one option among many)
	| "predict" // commit before the reveal: a lab gate, or a question before the SAY
	| "write-code" // an in-app Python lab with tests, or on their machine
	| "run-code" // an in-app Python lab (Run), or a command on their machine
	| "open-web" // a page or doc: exact URL and what to find
	| "local-look" // a file or folder on their machine or in the course: exact path and what to find
	| "decide" // a decision of theirs, with its options (Step.decision)
	| "worked" // a worked example, then the same with its last step blank
	| "by-hand" // trace or compute on paper; typed or a photo
	| "teach-back" // they explain it back
	| (string & {}); // examples, not a closed list: the planner names whatever activity fits the hard part

export interface Show {
	lab?: { id: string; scenario?: string; path: string };
	code?: string;
	figure?: string;
	fallback: string;
}

export interface Activity {
	kind: ActivityKind;
	instruction: string; // exact: what they do, where, with what
	predictFirst?: string;
	where?: { place: "app" | "machine" | "web" | "paper"; path?: string; url?: string; command?: string; needs?: string }; // needs: checked against machine.json
	timeboxMin: number;
	deliverable: string; // what they bring back
}

export type CheckForm = "trace" | "predict" | "number" | "explain" | "write" | "spot-bug" | "choice" | "pick" | "point" | "order" | (string & {});

/** A question, planned only where a wrong answer would tell the teacher something about the hard part its step serves. */
export interface CheckItem {
	form: CheckForm;
	q: string;
	expected: string; // worked out by the planner
	tolerance?: number; // number form
	// choice, pick, point, picture or order forms. Pick/point/picture: every wrong option names the real misconception that picks it.
	// Order: the options are the steps, listed in the TRUE order first to last (the dock shuffles them); `misconception` may be "".
	// Point: `where` is the part of the figure that option is ("the left box"). Picture options: `picture` is what to draw for that option.
	options?: { label: string; misconception: string; where?: string; picture?: string }[];
	figure?: string; // what to draw beside the question, exactly; the teacher draws it as a small svg (a point item needs an svg to click on) or a mermaid diagram
	probes?: string[]; // the prerequisites this item doubles as a probe of (course-plan skill ids, or concept names); placed inside normal activities
	level?: Level; // plans before prompt version 8 only
}

/** One of the one to three things that are hard or unclear for this learner here: a mechanism they cannot picture, a
 *  judgement with a fuzzy line, a choice with real trade-offs, a habit that misleads. The lesson spends its time there. */
export interface HardPart {
	id: string; // "h1"; steps and labs name it in `for`
	what: string;
	why: string; // why it is hard for THIS learner, from their record and words
}

/** Whose work a step is, with time to spare (the State block reads it): they decide and do it, it is done together, or the tutor shows it. */
export type StepOwner = "theirs" | "together" | "mine";
export const STEP_OWNERS: readonly StepOwner[] = ["theirs", "together", "mine"];

/** One move of the lesson, for one hard part, with what a good and a poor result look like. */
export interface Step {
	id: string; // "s3"; also the lesson-map node id, so questions carry it as nodeId
	title: string; // in words they already have; the map shows it as the step is reached
	for: string; // the id of the hard part this step serves
	owner?: StepOwner;
	skills: string[]; // course-plan skill ids, or concept names without a plan
	minutes: number;
	core: boolean;
	load: "low" | "medium" | "high"; // element interactivity
	say: string[]; // only what must be told here (a convention with its source, a bridge); empty when the move says it all
	show?: Show;
	activity: Activity; // their move
	good: string; // what a good result looks like (the worked answer, the full breakdown) and how they can check it themselves
	poor: string; // the likely poor result, what it shows, and the move then
	check: { items: CheckItem[]; target?: Level }; // questions only where a wrong answer tells the teacher something; often none (target: plans before version 8)
	faq: { q: string; a: string }[]; // at most two likely side questions, answers at most 3 sentences
	// Who does the work (docs/LESSON_ARCHITECTURE.md 14). Planned with time to spare: the State block raises help and its caps drop the stumble when there is no room.
	parent?: string; // the coarser step this one breaks down: a task's steps form a tree, broken down only where the learner reaches it (reveal state lives on the chat)
	help?: HelpRung; // the rung the step starts at
	ladder?: string[]; // 2-4 lines, from a question that turns attention to the step shown on a similar case, specific to this step
	decision?: { what: string; options: { option: string; means: string; poor?: string }[] }; // the one decision of theirs this step holds: 2-5 options and what each means for them; `poor`: why it goes wrong, in terms they already know
	stumble?: { trap: string; debrief: string; backTo?: string }; // a cheap, instructive wrong turn they are let take, the debrief that turns it into learning, and the step it sends them back to, if any
}

/** Where a step's help starts: they drive, a nudge, a pointer, part of it done with them, a worked step (core/assistance.ts). */
export type HelpRung = "drive" | "nudge" | "pointer" | "partial" | "worked";
export const HELP_RUNGS: readonly HelpRung[] = ["drive", "nudge", "pointer", "partial", "worked"];

/** Something the material says that the teacher may need, with where it says it, so it is told as the material's, never as shared ground. */
export interface Fact {
	fact: string;
	doc?: string; // a document id from the evidence
	path?: string; // an exact path from the evidence
	url?: string; // an exact url from the evidence
	at?: string; // the page, slide, section or line, when it lets them open or check it
}

export interface LabSpec {
	id: string; // semantic and reusable: "gl-pipeline", "cache-direct-mapped", "ros-topics"
	title: string;
	concepts: string[];
	discovery: string; // the one thing to find
	wrongPicture: string; // what they believe before
	model: {
		state: string; // the variables and what they mean
		step: string; // one transition, as pseudo-code or equations
		params: { name: string; type: "number" | "enum" | "bool" | "json"; default: unknown; range?: [number, number]; options?: string[]; label: string }[];
	};
	form: string; // the interaction chosen for THIS mechanism, and why it shows it best (a free canvas, a race, a bug hunt, wiring nodes, two runs side by side, a stepper ...)
	whyNotText?: string; // what the learner sees or finds by driving it that words cannot give (docs 5.0); required by the validator, on the spec or on the lab's entry
	stages?: string[]; // named checkpoints the truth table can name: LEX, PARSE, RUN; VERTEX, RASTER, FRAGMENT
	// Everything below is optional: only what the chosen form uses.
	views?: { id: string; shows: string }[]; // what is on screen, in a few cards
	toggles?: { id: string; label: string; breaks: string }[];
	sliders?: { id: string; label: string; param: string }[];
	chips?: { id: string; label: string; params: Record<string, unknown> }[]; // scenarios
	gates?: { id: string; atStage: string; prompt: string; answer: { kind: "number" | "choice" | "text"; tolerance?: number; options?: string[] } }[]; // predictions committed before a reveal
	truth: { params: Record<string, unknown>; at: string; expect: Record<string, unknown> }[]; // at least 2 cases worked by hand
	nudges?: string[]; // optional, at most 3: one short line each the TEACHER may say in chat, one at a time, tied to lab events; the lab itself never lists instructions
	fallback: string; // a text or SVG description if the lab fails
}

export interface LabRef {
	id: string;
	for: string; // the id of the hard part this lab serves
	spec?: LabSpec;
	whyNotText?: string; // a library lab reused without a spec: what it shows in THIS lesson that words cannot (docs 5.0)
	scenarios: { id: string; title: string; params: Record<string, unknown> }[];
}

/** A step the plan has named but not yet prepared (stage 1 of the two-stage plan, 10 Nov review 2 part 10): its title and place only.
 *  It becomes a full `Step` when the step before it opens (server/lesson-plan/next-step.ts). */
export interface OutlineStep {
	id: string; // "s3"
	title: string;
	for: string; // the id of the hard part it serves
	minutes: number;
	owner?: StepOwner;
	parent?: string;
}

export interface Runbook {
	version: 1;
	/** "opening": stage 1 only, `steps` holds the prepared steps so far and `outline` the rest. Absent or "full": every step is prepared. */
	stage?: "opening" | "full";
	/** "exam": a mock exam or re-exam session's plan (11 Nov). Never matched to a non-exam start, and no exam start takes a plan without it. */
	kind?: "exam";
	/** Steps named but not yet prepared, in order, after the last of `steps`. Empty or absent once every step is prepared. */
	outline?: OutlineStep[];
	key: string; // "cg/t-gl-pipeline", "prestanda/m6"
	course: string; // folder slug
	lesson: { id: string; title: string; moduleId?: string; skills: string[]; studyflowPart?: string };
	why: string; // planning note: why now and what it serves; never spoken as logistics
	goal: string; // "can trace one triangle from 9 floats to the pixels it covers"
	hard: HardPart[]; // one to three
	/** hooks: their words, projects, other courses. `level` and `assumptions` only on plans written before 12 Nov: a stated guess is a claim, not evidence. */
	pitch: { hooks: string[]; level?: "novice" | "some" | "strong"; assumptions?: string[] };
	minutes: { core: number; full: number }; // core steps fit `core`; stretch steps are cut first
	opening: { say: string[]; show?: Show; activity: Activity }; // the first message: hook, look, do; nothing else
	steps: Step[]; // at most one per 8 minutes of the block
	facts: Fact[]; // what the material says, with where; may be empty
	endCheck: CheckItem[]; // optional; may be empty
	tieTogether?: string; // where this leaves them, and the next step as theirs to choose
	labs: LabRef[];
	covered?: string[]; // an urgent plan only: ids of steps the conversation already covered before the plan arrived
	provenance: { model: string; effort: string; at: string; inputKey: string; promptVersion: number; kitVersion: number };
}

/** On the ChatRecord; a lesson never edits the cached runbook. */
export interface RunbookState {
	key: string;
	version: number;
	at: string; // current step id
	levels: Record<string, Level>;
	done: string[];
	skipped: string[];
	branches: { step: string; kind: "lost" | "bored" | "fast" | "frustrated"; at: string }[];
	detours: { step: string; note: string; at: string }[];
	stepStartedAt: string;
	/** Set when the plan landed after the lesson was already under way: the step it was adopted at. The card says "the conversation came first" while the lesson is still on that step. */
	late?: { at: string };
}

export type RunbookStatus = "preparing" | "opening-ready" | "ready" | "stale" | "failed";

/** data/runbooks/<course>/index.json */
export interface RunbookIndexEntry {
	version: number;
	inputKey: string;
	status: RunbookStatus;
	at: string;
	/** Copied from the runbook (and set when its run starts) so matching never has to open the runbook file. */
	kind?: "exam" | undefined;
	/** Why the last planner run for this lesson ended without a runbook, in words; a run that saves one clears it. */
	error?: string | undefined;
	/** The planner run writing this lesson now: when it started, the server process it runs in (one whose process is gone
	 *  was cut off by a restart), its mode and why it was started. Removed when the run ends, whichever way. */
	run?: { startedAt: string; pid: number; mode: "normal" | "urgent"; reason?: string } | undefined;
}
export type RunbookIndex = Record<string, RunbookIndexEntry>;
