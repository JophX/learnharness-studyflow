/**
 * THE CLIENT-BUNDLE LAW: a "use client" file may only reach, through value imports, modules the browser can run.
 * Webpack (`next build --webpack`) fails with UnhandledSchemeError on `node:crypto` when a client component imports a
 * barrel that re-exports a module using a Node built-in (src/core/coverage.ts via src/core/index.ts, found 10 Nov);
 * Turbopack tolerated it by luck and cost 7 GB to build. This cheap static walk fails the suite the moment any
 * client file's import graph reaches a Node built-in or the "server-only" marker package. (Pure modules that live under src/server, e.g. course-setup/watch.ts, are fine.)
 * Type-only imports/exports are erased and ignored; dynamic import() and require() are followed too.
 */
import assert from "node:assert/strict";
import { builtinModules } from "node:module";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const BUILTINS = new Set(builtinModules.filter((m) => !m.startsWith("_")));
const EXTS = [".ts", ".tsx", ".js", ".mjs", ".jsx"];

/** Every file under `dir` (skipping node_modules and dot-folders) with a source extension. */
function walk(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		if (name.startsWith(".") || name === "node_modules") continue;
		const p = path.join(dir, name);
		const st = statSync(p);
		if (st.isDirectory()) walk(p, out);
		else if (/\.(tsx?|jsx?|mjs)$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
	}
	return out;
}

/** Value import/export/require specifiers of a source text (type-only forms and comments dropped). */
export function valueSpecifiers(source: string): string[] {
	const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
	const specs: string[] = [];
	// import x from "m" / import "m" / export * from "m" / export { a } from "m" â€” not `import type` / `export type`.
	const staticRe = /\b(?:import|export)\s+(type\s+)?(?:[\w*${}\s,]*?\s+from\s+)?["']([^"']+)["']/g;
	for (const m of text.matchAll(staticRe)) if (!m[1]) specs.push(m[2] ?? "");
	for (const m of text.matchAll(/\b(?:import|require)\(\s*["']([^"']+)["']\s*\)/g)) specs.push(m[1] ?? "");
	return specs;
}

function resolveLocal(spec: string, from: string): string | null {
	const base = spec.startsWith("@/") ? path.join(root, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
	if (!base) return null;
	for (const c of [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => path.join(base, "index" + e))]) {
		if (existsSync(c) && statSync(c).isFile()) return c;
	}
	return null;
}

const rel = (p: string) => path.relative(root, p).split(path.sep).join("/");
const isBuiltin = (spec: string) => spec.startsWith("node:") || BUILTINS.has(spec.split("/")[0] ?? "");

/** The first forbidden thing reachable from `entry`, as a readable chain, or null. */
export function firstViolation(entry: string, cache = new Map<string, string | null>()): string | null {
	const visiting = new Set<string>();
	const visit = (file: string): string | null => {
		if (cache.has(file)) return cache.get(file) ?? null;
		if (visiting.has(file)) return null;
		visiting.add(file);
		let found: string | null = null;
		{
			for (const spec of valueSpecifiers(readFileSync(file, "utf8"))) {
				if (isBuiltin(spec) || spec === "server-only") { found = `${rel(file)} imports ${spec}`; break; }
				const target = resolveLocal(spec, file);
				if (!target) continue;
				const sub = visit(target);
				if (sub) { found = `${rel(file)} -> ${sub}`; break; }
			}
		}
		visiting.delete(file);
		cache.set(file, found);
		return found;
	};
	return visit(entry);
}

describe("client bundle purity", () => {
	it("the detector sees node: built-ins and bare built-ins, and skips type-only imports", () => {
		assert.deepEqual(valueSpecifiers(`import { a } from "node:crypto";\nimport type { B } from "./b.ts";\nexport type { C } from "./c.ts";\nexport * from "./d.ts";\nconst e = await import("fs");`), ["node:crypto", "./d.ts", "fs"]);
		assert.equal(isBuiltin("node:crypto"), true);
		assert.equal(isBuiltin("crypto"), true);
		assert.equal(isBuiltin("react"), false);
	});

	it('no "use client" file reaches a Node built-in or "server-only"', () => {
		const clients = [...walk(path.join(root, "app")), ...walk(path.join(root, "components"))].filter((f) => /^\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/.*\n\s*)*["']use client["']/.test(readFileSync(f, "utf8")));
		assert.ok(clients.length > 20, `expected many client files, found ${clients.length}`);
		const cache = new Map<string, string | null>();
		const bad = clients.map((f) => [rel(f), firstViolation(f, cache)] as const).filter(([, v]) => v);
		assert.deepEqual(bad.map(([f, v]) => `${f}: ${v}`), []);
	});
});
