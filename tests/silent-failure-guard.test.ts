import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";

/**
 * Rule 33 (no silent failures): an empty catch or a `.catch(() => {})` in the UI or the API routes hides an error
 * from the user. Where swallowing is right (best-effort cleanup, a cache miss with a fallback), a comment on the same
 * line or one of the 3 lines above must say why. Everything else must show the error where the user acted.
 */
const ROOTS = ["components", path.join("app", "api")];
// Files another worker is editing right now; delete an entry once its swallow carries a "why" comment.
const PENDING_OWNER: string[] = ["components/study-timer.tsx", "components/studyflow-panel.tsx", "components/studyflow-watch.ts"]; // the StudyFlow fixer owns these
const EMPTY =[/catch\s*(\([^)]*\))?\s*\{\s*\}/, /\.catch\(\s*\(\s*\w*\s*\)\s*=>\s*(\{\s*\}|undefined)\s*\)/];

function files(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = path.join(dir, e.name);
		return e.isDirectory() ? files(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
	});
}

describe("silent failures", () => {
	it("every swallowed error in components/ and app/api/ says why", () => {
		const bad: string[] = [];
		for (const root of ROOTS) for (const file of files(root)) {
			const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
			lines.forEach((line, i) => {
				const hit = EMPTY.map((re) => re.exec(line)).find(Boolean);
				if (!hit) return;
				const after = line.slice(hit.index + hit[0].length);
				const above = lines.slice(Math.max(0, i - 3), i).map((l) => l.trim());
				const commented = /\/\/|\/\*/.test(after) || /\/\/|\/\*/.test(line.slice(0, hit.index)) || above.some((l) => /(^|\s)\/\/|\/\*|^\*|\*\/$/.test(l));
				if (!commented && !PENDING_OWNER.includes(file.replaceAll("\\", "/"))) bad.push(`${file.replaceAll("\\", "/")}:${i + 1}: ${line.trim().slice(0, 100)}`);
			});
		}
		assert.deepEqual(bad, []);
	});
});
