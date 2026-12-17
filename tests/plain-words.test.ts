import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { shownCourseName } from "../src/core/course-name.ts";
import { plainDate, plainWhen } from "../src/core/when.ts";
import { plainWhy } from "../src/core/retention.ts";
import { looksLikeCode } from "../components/doc-reader.tsx";

/**
 * Guard for audit item 10 (the review notes): no course code, ISO date or calendar label reaches the
 * screen. Names go through shownCourseName, dates through plainDate / plainWhen. These scans fail the moment a new site
 * bypasses them.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
function files(dir: string, ext: RegExp, out: string[] = []): string[] {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		if (e.name === "node_modules" || e.name === ".next" || e.name === "api") continue;
		const p = path.join(dir, e.name);
		if (e.isDirectory()) files(p, ext, out);
		else if (ext.test(e.name)) out.push(p);
	}
	return out;
}
const read = (p: string) => fs.readFileSync(p, "utf8");
const rel = (p: string) => path.relative(ROOT, p).replace(/\\/g, "/");

describe("course names, never codes", () => {
	it("strips the mark and prefers the full name", () => {
		assert.equal(shownCourseName({ title: "· Sleep", name: "Sleep and health" }), "Sleep and health");
		assert.equal(shownCourseName({ title: "* Mobile Robotics" }), "Mobile Robotics");
	});
	it("payload builders map folders through shownCourseName, never f.title", () => {
		for (const f of ["src/server/library.ts", "src/server/concept-map.ts", "src/server/library-search.ts", "src/store/concepts.ts"]) {
			assert.ok(!/\[f\.slug,\s*f\.title\]/.test(read(path.join(ROOT, f))), `${f} maps a folder to its raw title`);
		}
	});
	it("the course setup page hands the dialog full names", () => {
		assert.ok(!/title:\s*f\.title\b/.test(read(path.join(ROOT, "app/course/new/page.tsx"))));
	});
});

describe("dates in plain words", () => {
	const now = new Date("2026-11-12T12:00:00").getTime();
	it("plainDate has no ISO form and drops the near year", () => {
		assert.equal(plainDate("2027-01-11T09:00:00", now), "11 January");
		assert.ok(!/\d{4}-\d{2}-\d{2}/.test(plainDate("2026-11-03", now)));
	});
	it("plainWhen speaks relative days", () => {
		assert.equal(plainWhen("2026-11-12T08:00:00", now), "today");
		assert.equal(plainWhen("2026-11-11T08:00:00", now), "yesterday");
		assert.equal(plainWhen("2026-11-09T08:00:00", now), "3 days ago");
		assert.equal(plainWhen("2026-11-13T08:00:00", now), "tomorrow");
	});
	it("plainWhy drops percentages and sentence-cases the reason", () => {
		const w = plainWhy("fading (93% recalled); you need it for the Mobile Robotics exam on 11 January");
		assert.ok(!/%/.test(w));
		assert.match(w, /^Fading\./);
		assert.match(w, /Needed for the Mobile Robotics exam on 11 January\.$/);
	});
	it("no component slices an ISO date or uses toLocaleDateString", () => {
		const bad = /\.slice\(0,\s*10\)|toLocaleDateString\(|toISOString\(\)\.slice/;
		const hits = [...files(path.join(ROOT, "components"), /\.tsx$/), ...files(path.join(ROOT, "app"), /\.tsx$/)]
			.filter((p) => bad.test(read(p))).map(rel);
		assert.deepEqual(hits, []);
	});
});

describe("internal words stay hidden", () => {
	it("code lines and keywords are not concepts to show", () => {
		for (const n of ["const", "switch (cg)", "x = 1;", "int"]) assert.ok(looksLikeCode(n), n);
		for (const n of ["Kalman filter", "Sleep", "Integration"]) assert.ok(!looksLikeCode(n), n);
	});
	it("the doc reader no longer offers Copy for AI / Paste reply, the path no I know this", () => {
		assert.ok(!/Copy for AI|Paste reply/.test(read(path.join(ROOT, "components/doc-reader.tsx")).replace(/\/\*[\s\S]*?\*\//g, "")));
		assert.ok(!/I know this/.test(read(path.join(ROOT, "components/learning-path.tsx"))));
	});
	it("the learning path and job lines carry no source labels or shouting labels", () => {
		assert.ok(!/from your documents|SOURCE\[/.test(read(path.join(ROOT, "components/learning-path.tsx"))));
		for (const f of ["components/artifacts/dispatch-card.tsx", "components/artifacts/steer-card.tsx"]) {
			assert.ok(!/uppercase/.test(read(path.join(ROOT, f)).replace(/\/\*[\s\S]*?\*\//g, "")), `${f} still shouts a label`);
		}
	});
});
