// Guard (6 Nov): import.meta.dirname is undefined in the Turbopack server bundle, so six course-setup prompt loads
// threw "The "path" argument must be of type string" in production while tsx tests (where it is defined) passed.
// Anchor source-relative paths on PATHS.root (config.ts) instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["app", "components", "src"];
const SRC = /\.(ts|tsx|mjs|js)$/;
const BANNED: Array<[RegExp, string]> = [
	[/import\.meta\.dirname/, "import.meta.dirname"],
	[/import\.meta\.filename/, "import.meta.filename"],
	[/\b__dirname\b/, "__dirname"],
	// createRequire(import.meta.url) only resolves a package, never a source file path: fine in the bundle.
	[/(?<!createRequire\()import\.meta\.url/, "import.meta.url (use PATHS.root)"],
];

function walk(dir: string, out: string[]): void {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walk(p, out);
		else if (SRC.test(name) && !/\.test\.[tj]sx?$/.test(name)) out.push(p);
	}
}

test("no source file derives paths from import.meta.dirname / __dirname / import.meta.url", () => {
	const files: string[] = [];
	for (const r of ROOTS) if (existsSync(r)) walk(r, files);
	const hits: string[] = [];
	for (const f of files) {
		readFileSync(f, "utf8").split("\n").forEach((line, i) => {
			if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
			for (const [re, label] of BANNED) if (re.test(line)) hits.push(`${f}:${i + 1} ${label}`);
		});
	}
	assert.deepEqual(hits, [], `use PATHS.root (config.ts), not module-relative paths:\n${hits.join("\n")}`);
});

test("every setup prompt the course-setup modules load exists on disk", () => {
	const files: string[] = [];
	walk(join("src", "server", "course-setup"), files);
	const names = new Set<string>();
	for (const f of files) {
		for (const m of readFileSync(f, "utf8").matchAll(/(?:setupPrompt|promptOf)\(\s*"([^"]+)"/g)) names.add(m[1]!);
	}
	assert.ok(names.size >= 5, `expected >= 5 setup prompt loads, found ${[...names].join(", ")}`);
	const missing = [...names].filter((n) => !existsSync(join("src", "agent", "prompts", "setup", n)));
	assert.deepEqual(missing, []);
});
