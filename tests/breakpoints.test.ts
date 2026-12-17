/** Guard (review B, B2): Tailwind 4 emits px arbitrary breakpoints BEFORE rem ones, so `min-[1900px]:` loses to `2xl:`. Use a named rem breakpoint (3xl) instead. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = path.join(dir, name);
		if (statSync(p).isDirectory()) walk(p, out);
		else if (/\.tsx?$/.test(name)) out.push(p);
	}
	return out;
}

describe("breakpoints", () => {
	it("no px arbitrary breakpoints (min-[Npx]: / max-[Npx]:) in components/ or app/", () => {
		const bad: string[] = [];
		for (const d of ["components", "app"]) for (const f of walk(path.join(root, d))) {
			readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => { if (/\b(min|max)-\[\d+px\]:/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}`); });
		}
		assert.deepEqual(bad, [], "use a named rem breakpoint such as 3xl: (see globals.css @theme)");
	});
	it("the 3xl breakpoint exists, in rem, above 2xl", () => {
		const css = readFileSync(path.join(root, "app/globals.css"), "utf8");
		assert.match(css, /--breakpoint-3xl:\s*118\.75rem/);
	});
});
