import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-setup-override-"));
process.env.LH_DATA_DIR = DATA;
const { setupPrompt, setSetupSwitchSource } = await import("../src/agent/setup-prompts.ts");
const { isValidSegmentPath } = await import("../src/core/prompt-segments.ts");
const { effectiveSetupSegments, allSegmentPaths } = await import("../src/agent/prompt-segments.ts");

after(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe("setup prompt overrides", () => {
	const dir = path.join(DATA, "prompts", "setup");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "doc-role.md"), "  MY OVERRIDE  ");
	const source = setupPrompt("doc-role.md");
	it("setup/ paths are valid segments; others stay invalid", () => {
		assert.ok(isValidSegmentPath("setup/doc-role.md"));
		assert.ok(!isValidSegmentPath("setup/../x.md"));
		assert.ok(!isValidSegmentPath("setup/a/b.md"));
		assert.ok(allSegmentPaths().includes("setup/doc-role.md"));
	});
	it("the file alone does nothing: the switch must be on", () => {
		assert.equal(setupPrompt("doc-role.md", {}), source);
		assert.equal(setupPrompt("doc-role.md", { "setup/doc-role.md": false }), source);
	});
	it("switch on + file present gives the override; a missing file falls back to the source", () => {
		assert.equal(setupPrompt("doc-role.md", { "setup/doc-role.md": true }), "MY OVERRIDE");
		assert.equal(setupPrompt("exam-parse.md", { "setup/exam-parse.md": true }), setupPrompt("exam-parse.md"));
	});
	it("callers without switches read the registered settings source", () => {
		setSetupSwitchSource(() => ({ "setup/doc-role.md": true }));
		assert.equal(setupPrompt("doc-role.md"), "MY OVERRIDE");
		setSetupSwitchSource(() => ({}));
		assert.equal(setupPrompt("doc-role.md"), source);
	});
	it("the segment listing shows source, override and effective state", () => {
		const seg = effectiveSetupSegments({ "setup/doc-role.md": true }).find((s) => s.path === "setup/doc-role.md")!;
		assert.equal(seg.enabled, true);
		assert.equal(seg.sourceText.trim(), source);
		assert.ok(effectiveSetupSegments({}).every((s) => !s.enabled));
	});
});
