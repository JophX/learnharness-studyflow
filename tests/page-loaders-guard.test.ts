/** G-18 (C2): a page-level GET whose body is parsed without checking the response turns a server failure into a believable empty state. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
	const p = path.join(dir, e.name);
	if (e.isDirectory()) return e.name === "api" || e.name === "node_modules" ? [] : walk(p);
	return /\.tsx?$/.test(e.name) ? [p] : [];
});

describe("page loaders", () => {
	it("never parse a GET body without checking the response (use lib/ok-json)", () => {
		const bad: string[] = [];
		for (const f of [...walk("app"), ...walk("components")]) {
			const s = fs.readFileSync(f, "utf8");
			for (const m of s.matchAll(/\b(?:fetch|dedupedFetch)\(/g)) {
				let seg = s.slice(m.index, m.index! + 420);
				const n = seg.slice(5).search(/\b(?:fetch|dedupedFetch)\(/);
				if (n >= 0) seg = seg.slice(0, n + 5);
				if (/method:\s*"(POST|PUT|DELETE|PATCH)"/.test(seg.slice(0, 200))) continue;
				if (seg.includes(".json()") && !/\.ok\b|\.status\b|okJson/.test(seg)) bad.push(`${f}:${s.slice(0, m.index).split("\n").length}`);
			}
		}
		assert.deepEqual(bad, []);
	});
	it("the profile page shows a failed load with Retry, not the empty note", () => {
		const s = fs.readFileSync("app/profile/page.tsx", "utf8");
		assert.match(s, /okJson/);
		assert.match(s, /profile-load-failed/);
		assert.match(s, /profile-retry/);
	});
});
