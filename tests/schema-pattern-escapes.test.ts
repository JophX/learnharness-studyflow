// Guard (7 Nov 2026): a tool schema pattern written as "^\d{4}-\d{2}-\d{2}$" in a normal string literal loses its
// backslashes ("^d{4}-d{2}-d{2}$"), so every real date failed validation and the companion could not read the
// learner's week. Every `pattern:` string literal must escape regex classes as "\\d", and the date pattern must accept a date.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const files = (dir: string): string[] =>
	readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
	});

test("no pattern string literal uses a single-backslash regex class", () => {
	const bad: string[] = [];
	for (const f of files(join(process.cwd(), "src"))) {
		const src = readFileSync(f, "utf8");
		for (const m of src.matchAll(/pattern:\s*"((?:[^"\\]|\\.)*)"/g)) {
			// In source text, a lone backslash before a regex class letter is a string escape that JS drops.
			if (/(^|[^\\])\\[dDwWsSbB]/.test(m[1]!)) bad.push(`${f}: ${m[1]}`);
		}
	}
	assert.deepEqual(bad, []);
});

test("the companion date pattern accepts a real date", async () => {
	const src = readFileSync(join(process.cwd(), "src/agent/tools/companion.ts"), "utf8");
	const lit = /const date = Type\.String\(\{ pattern: ("(?:[^"\\]|\\.)*")/.exec(src)?.[1];
	assert.ok(lit, "date pattern literal found");
	const pattern = JSON.parse(lit!) as string;
	assert.ok(new RegExp(pattern).test("2026-10-31"));
	assert.ok(!new RegExp(pattern).test("31/10/2026"));
});
