// Guard (5 Nov): a Windows-1252 byte (0x85, "…") in two components aborted the production build
// ("failed to convert rope into string"). Every source file must be valid UTF-8, checked here in milliseconds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["app", "components", "src", "tests", "scripts"];
const EXT = /\.(ts|tsx|mjs|js|md|css|json)$/;

function walk(dir: string, out: string[]): void {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walk(p, out);
		else if (EXT.test(name)) out.push(p);
	}
}

test("every source file is valid UTF-8", () => {
	const files: string[] = [];
	for (const r of ROOTS) walk(r, files);
	const decoder = new TextDecoder("utf-8", { fatal: true });
	const bad = files.filter((f) => {
		try { decoder.decode(readFileSync(f)); return false; } catch { return true; }
	});
	assert.deepEqual(bad, [], `not valid UTF-8 (re-save as UTF-8): ${bad.join(", ")}`);
});

// A literal NUL inside a string makes git treat the file as binary (no diffs, no review); write the escape "\u0000".
test("no source file holds a literal NUL character", () => {
	const files: string[] = [];
	for (const r of ROOTS) walk(r, files);
	const bad = files.filter((f) => readFileSync(f).includes(0));
	assert.deepEqual(bad, [], `literal NUL in (use the \\u0000 escape): ${bad.join(", ")}`);
});
