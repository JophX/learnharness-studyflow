import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

/**
 * G05b (C1, silent failure): every write a learner can trigger from components/ (a fetch with POST, PUT, PATCH or DELETE)
 * looks at the answer (`.ok` or `.status`), or reports through failAction, or says on its line "best-effort:" why losing it
 * is harmless (a ping, a warm-up, a remembered position). A write whose result is ignored is a silent failure.
 * Files another worker is editing right now go in PENDING_OWNER; the list must shrink.
 */
const PENDING_OWNER = ["components/study-timer.tsx", "components/studyflow-panel.tsx"];

function files(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = path.join(dir, e.name);
		return e.isDirectory() ? files(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
	});
}

describe("learner-action writes report failures", () => {
	it("no write in components/ ignores its result", () => {
		const bad: string[] = [];
		for (const file of files("components")) {
			const rel = file.replaceAll("\\", "/");
			if (PENDING_OWNER.includes(rel)) continue;
			const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
			lines.forEach((line, i) => {
				if (!/method: "(POST|PUT|PATCH|DELETE)"/.test(line)) return;
				const ctx = lines.slice(Math.max(0, i - 6), i + 12).join("\n");
				if (!/\.ok\b|\.status\b|failAction\(|best-effort:/.test(ctx)) bad.push(`${rel}:${i + 1}: ${line.trim().slice(0, 90)}`);
			});
		}
		assert.deepEqual(bad, []);
	});

	it("the sidebar rename and New course say when they fail and keep what was typed", () => {
		const src = fs.readFileSync("components/sidebar.tsx", "utf8");
		const create = src.slice(src.indexOf("const createCourse"), src.indexOf("const moveToFolder"));
		assert.match(create, /failAction\("Creating the course"/);
		assert.ok(create.indexOf("failAction") < create.indexOf("setNewFolderTitle(null);\n\t\trouter.push") || /setNewFolderTitle\(null\);\s*router\.push/.test(create), "the input closes only after success");
		assert.ok(!/setNewFolderTitle\(null\);\s*\n\s*if \(!title\.trim\(\)\) return;/.test(create), "the input must not close before the request settles");
		const rename = src.slice(src.indexOf("const commitRename"), src.indexOf("// Delete success"));
		assert.match(rename, /failAction\(`Renaming the session to/);
	});
});
