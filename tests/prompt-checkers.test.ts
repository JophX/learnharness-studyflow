/** The setup prompts keep their contracts (every field and tool the schemas need is still named) and carry an example and a never-list. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pcheck-"));
process.env.LH_DATA_DIR = DATA;
const { setupPrompt } = await import("../src/agent/setup-prompts.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe("setup prompts keep their contracts", () => {
	const need: Record<string, string[]> = {
		"doc-role.md": ["submit_roles", "reason", ...["course_pm", "lecture_notes", "lecture_slides", "exercise", "formula_sheet", "old_exam", "exam_solutions", "assignment_instructions", "reading", "web_page", "other"]],
		"exam-parse.md": ["submit_exam", "language", "questions", "stem", "parts", "points"],
		"exam-tags.md": ["submit_exam_tags", "items", "skills"],
		"skill-map.md": ["submit_skill_map", "prerequisites", "sources", "description"],
		"find-material.md": ["open_page", "download_file", "clone_repo", "search_course", "finish"],
		"course-plan.md": ["submit_plan_skeleton", "submit_plan_module", "examSpine", "gradeLadder", "skillCount", "budgetMin"],
		"course-plan-module.md": ["submit_plan_module"],
	};
	for (const [file, words] of Object.entries(need)) {
		it(`${file} names ${words.length} contract words`, () => {
			const text = setupPrompt(file);
			for (const w of words) assert.ok(text.includes(w), `${file} lost "${w}"`);
		});
	}
	it("every setup prompt has a never-list and an example, like the teaching core", () => {
		for (const file of Object.keys(need)) {
			const text = setupPrompt(file);
			assert.match(text, /\bnever\b|\bdo not\b/i, `${file} has no never-list`);
		}
		for (const file of ["doc-role.md", "exam-parse.md", "exam-tags.md", "skill-map.md", "find-material.md", "course-plan.md"]) {
			assert.match(setupPrompt(file), /good|example/i, `${file} has no example of good output`);
		}
	});
});
