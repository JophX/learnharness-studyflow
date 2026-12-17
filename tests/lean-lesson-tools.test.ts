/** A lesson with a plan keeps demo, visual and pdf (12 Nov restore of upstream behaviour); graded work gets no demo. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTeacherTools, type TeacherToolContext } from "../src/agent/tools.ts";

const ctx = (extra: object = {}) => ({
	chatId: "c1",
	chatStore: { getChat: () => ({ runbook: { steps: [] } }), listChats: () => [] },
	jobStore: { findJobByToolCallId: () => undefined },
	spawn: () => undefined,
	...extra,
}) as unknown as TeacherToolContext;

describe("planned lesson tools", () => {
	it("keep demo, visual and pdf", () => {
		const names = Object.keys(createTeacherTools(ctx()));
		for (const n of ["demo", "visual", "pdf"]) assert.ok(names.includes(n), n);
	});
	it("graded work gets no demo, still visual and pdf", () => {
		const names = Object.keys(createTeacherTools(ctx({ graded: true })));
		assert.ok(!names.includes("demo"));
		assert.ok(names.includes("visual") && names.includes("pdf"));
	});
	it("graph readers join only when the graph store is passed", () => {
		assert.ok(!Object.keys(createTeacherTools(ctx())).includes("list_sessions"));
		const g = { readNodes: () => [] } as never;
		assert.ok(Object.keys(createTeacherTools(ctx({ graphStore: g }))).includes("list_sessions"));
	});
});
