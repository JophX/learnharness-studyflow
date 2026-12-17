/**
 * The fixed learner scripts. Each opens with the learner's own words (the first ones are real messages from real use),
 * then a scripted learner (Haiku, in their voice: short, blunt, dictated) carries on for about ten turns. The quirks fall on
 * fixed turns so two runs of the same scenario are comparable: choose badly once, stall once, ask once.
 */
export interface Scenario {
	id: string;
	title: string;
	/** The learner's fixed first messages, one per turn, in order. */
	opening: string[];
	/** Who they are and what state they are in, for the scripted learner. */
	persona: string;
	/** Learner turns in all (the opening counts). */
	turns: number;
	/** 1-based turn numbers on which the learner is told to choose badly, stall, or ask a real question. */
	quirks: { wrong: number; stall: number; ask: number };
	/** Extra, repeated behaviour (the overloaded learner says so again). */
	also?: { turn: number; direction: string }[];
}

const VOICE = "You are a master's student in computer science who types fast and dictates: short, blunt, lowercase, no pleasantries, often under 20 words. You never explain your reasoning unless asked, never thank the tutor, and never write like an AI.";

export const SCENARIOS: Scenario[] = [
	{
		id: "mb-paper-selection",
		title: "Mobile robotics: missed a week, paper selection",
		opening: ["man, I missed the whole week last week in mobile robotics. what should I do?", "what is the paper selection about, and when do I have to hand something in?", "okay, let's pick a paper"],
		persona: `${VOICE} You missed a week of mobile robotics and have to pick a research paper for a course assignment. You know basic SLAM and ROS words but have read none of the candidate papers.`,
		turns: 10,
		quirks: { wrong: 5, stall: 7, ask: 9 },
	},
	{
		id: "cg-opengl-first",
		title: "Computer graphics: first lesson, nothing done yet",
		opening: ["i have not done anything in CG", "lets start a session right now, from the start"],
		persona: `${VOICE} You have done nothing in computer graphics this term and the OpenGL pipeline is new to you; you know C++ and linear algebra reasonably.`,
		turns: 10,
		quirks: { wrong: 4, stall: 6, ask: 8 },
	},
	{
		id: "mb-ros-concept",
		title: "Mobile robotics: ROS topics against services",
		opening: ["lets do ros. i keep mixing up topics and services", "ok"],
		persona: `${VOICE} You have run ROS tutorials by copy-pasting but cannot say when you would use a topic and when a service.`,
		turns: 10,
		quirks: { wrong: 4, stall: 6, ask: 8 },
	},
	{
		id: "perf-matmul",
		title: "Performance programming: a slow matrix multiply",
		opening: ["my matmul exercise for perf programming is slow, i have it open now. ikj loop order, no blocking yet", "i dont know what to measure first"],
		persona: `${VOICE} You are working on a real matrix-multiply exercise in C and want to make it fast. You know what a cache is in outline but have never measured misses.`,
		turns: 10,
		quirks: { wrong: 4, stall: 6, ask: 8 },
	},
	{
		id: "overloaded",
		title: "Overloaded: six things due, cannot think",
		opening: ["i have like six things due and im drowning. i cant think straight. just start somewhere", "idk"],
		persona: `${VOICE} You are overwhelmed and tired. Your answers are shorter than usual, and you tell the tutor so when it asks for more than you can give.`,
		turns: 10,
		quirks: { wrong: 5, stall: 4, ask: 8 },
		also: [{ turn: 3, direction: "say that this is too much, one thing at a time" }, { turn: 7, direction: "say you are lost and it is going too fast" }],
	},
	{
		id: "deadline-hours",
		title: "A deadline in hours",
		opening: ["the CG assignment is due in 3 hours and i still dont understand the shader part. help", "i just need to get the vertex shader working, thats it"],
		persona: `${VOICE} Your computer graphics assignment is due in three hours. You have the code open, the vertex shader does not compile, and you want it working rather than a lecture.`,
		turns: 8,
		quirks: { wrong: 4, stall: 5, ask: 7 },
	},
];

export const scenarioById = (id: string) => SCENARIOS.find((s) => s.id === id);
