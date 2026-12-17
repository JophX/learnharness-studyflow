import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

// Principles audit item 10: no raw tool ids, "Pick nodes" or "steer the lesson" in
// text the learner sees or in prompts sent as their own message.
const SKIP = /folder-view|course-setup|upload|library|today-view|home|study|agent-section/;
const BANNED = [/\b(connections_read|concept_link|course_read|course_write|course_mark|folder_file)\b/, /Pick nodes/, /steer the lesson/i, /Base URL"/];

function files(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
	);
}

describe("plain wording in components", () => {
	it("shows no raw tool ids or developer phrases", () => {
		const bad: string[] = [];
		for (const f of files("components")) {
			if (SKIP.test(f)) continue;
			const src = readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
			for (const re of BANNED) if (re.test(src)) bad.push(`${f}: ${re}`);
		}
		assert.deepEqual(bad, []);
	});
});
