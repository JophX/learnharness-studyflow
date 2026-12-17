import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { courseCodeRules, nameCourseCodes } from "../src/core/course-name.ts";
import { folderTabTitle } from "../src/core/tab-title.ts";
import { recapPrompt, RECAP_SYSTEM } from "../src/core/summaries.ts";
import { extractPrompt, EXTRACT_SYSTEM } from "../src/core/learner-memory-extract.ts";

const folders = [
	{ title: "MR", name: "Mobile Robotics", studyflowCode: "MB", studyflowCourse: "MR" },
	{ title: "PRESTANDA", name: "Performance Programming", studyflowCode: "PRESTANDA", studyflowCourse: "PRESTANDA" },
	{ title: "AI", studyflowCode: "AI", studyflowCourse: "AI" },
];
const rules = courseCodeRules(folders);

describe("course codes shown as names (display only)", () => {
	it("rules come from folders that have a name; a nameless folder adds none", () => {
		assert.deepEqual(rules.map((r) => r.code).sort(), ["MB", "MR", "PRESTANDA"]);
	});
	it("replaces a whole-word code", () => {
		assert.equal(nameCourseCodes("Screening MB papers: one search", rules), "Screening Mobile Robotics papers: one search");
		assert.equal(nameCourseCodes("Continued Assignment 2 paper choice in MB.", rules), "Continued Assignment 2 paper choice in Mobile Robotics.");
		assert.equal(nameCourseCodes("the MB course (MB)", rules), "the Mobile Robotics course (Mobile Robotics)");
	});
	it("leaves longer words, lowercase, units, paths and URLs alone", () => {
		for (const t of ["an MBA degree", "the mb course", "5 MB of RAM", "5MB file", "see mb/Slides", "open MB/Slides/a.pdf", "MB.pdf", "https://x.com/MB", "C:\files\MB", "MB_notes"]) assert.equal(nameCourseCodes(t, rules), t);
	});
	it("does nothing without rules, and never touches a nameless course's code", () => {
		assert.equal(nameCourseCodes("AI and MB", []), "AI and MB");
		assert.equal(nameCourseCodes("AI course", rules), "AI course");
	});
});

describe("page title", () => {
	it("a folder's tab uses the course name, not StudyFlow's code (MR)", () => {
		assert.equal(folderTabTitle({ title: "MR", name: "Mobile Robotics" }), "Mobile Robotics · Learning Harness");
		assert.equal(folderTabTitle({ title: "Mixed review" }), "Mixed review · Learning Harness");
		assert.equal(folderTabTitle(null), "Folder · Learning Harness");
	});
});

describe("writers are told to use names", () => {
	it("recap and memory prompts carry the name rule, the code glossary, and no 'the student'", () => {
		const p = recapPrompt({ codes: rules, transcript: "x", kind: "teach", course: "Mobile Robotics", currentTitle: "t" });
		assert.ok(p.includes("MB = Mobile Robotics"));
		const e = extractPrompt({ codes: rules, transcript: "x", notes: [], title: "t", kind: "teach", date: "2026-11-12" });
		assert.ok(e.includes("MB = Mobile Robotics"));
		for (const s of [RECAP_SYSTEM, EXTRACT_SYSTEM]) { assert.match(s, /never by a short code/); assert.doesNotMatch(s, /for the student|about one student/); }
	});
});
