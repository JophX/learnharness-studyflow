import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { composeInstructions } from "../src/agent/teacher-agent.ts";

// The assistant must know the place it lives in: every visible sidebar entry and
// the self-service tools stay named in the shared "the app" fragment.
const fragment = fs.readFileSync("src/agent/prompts/shared/17-the-app.md", "utf-8");
const sidebar = fs.readFileSync("components/sidebar.tsx", "utf-8");

describe("the-app prompt fragment", () => {
	for (const label of ["Today", "Concepts", "Search", "Profile", "Settings", "New session", "New course"]) {
		it(`sidebar label "${label}" exists in the sidebar and in the fragment`, () => {
			assert.ok(sidebar.includes(label), `${label} vanished from components/sidebar.tsx: update the fragment`);
			assert.ok(fragment.includes(label), `${label} missing from 17-the-app.md`);
		});
	}
	for (const tool of ["workspace", "folder_file", "change_setting"]) {
		it(`names the ${tool} tool`, () => assert.ok(fragment.includes(`\`${tool}\``)));
	}
	it("reaches teacher, companion and practice", () => {
		for (const kind of ["teacher", "companion", "practice"] as const) {
			assert.ok(composeInstructions(kind).includes("## Where you live"), kind);
		}
	});
});
