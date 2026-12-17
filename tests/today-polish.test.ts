import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { blockLabel } from "../src/core/block-title.ts";
import { readableDocTitle } from "../src/core/doc-title.ts";

describe("StudyFlow block titles read as a person would say them", () => {
	it("the step is the title, the task the context; the data is not touched", () => {
		const raw = "Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection";
		assert.deepEqual(blockLabel(raw, "MB"), { title: "Paper selection", context: "Assignment 2" });
		assert.equal(raw, "Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection");
	});
	it("a title without that shape is only given English event words", () => {
		assert.deepEqual(blockLabel("CG · Föreläsning", "CG"), { title: "CG · Lecture", context: "" });
		assert.deepEqual(blockLabel("Laboration 1: Stabilitet", "MB"), { title: "Laboration 1: Stabilitet", context: "" });
	});
});

describe("file-name titles", () => {
	it("a slug reads as words, a real title and a folder path stay", () => {
		assert.equal(readableDocTitle("l00-opengl-intro-slides"), "L00 opengl intro slides");
		assert.equal(readableDocTitle("Compendia/Karaman_Frazzoli_RRT"), "Compendia/Karaman Frazzoli RRT");
		assert.equal(readableDocTitle("Course PM 2025"), "Course PM 2025");
		assert.equal(readableDocTitle("Notes"), "Notes");
	});
});

describe("one heading style", () => {
	it("no section heading (h2/h3) is upper-case and letter-spaced: the design system's .lh-label is sentence case", () => {
		const dir = path.join(import.meta.dirname, "..", "components");
		const bad: string[] = [];
		const walk = (d: string) => {
			for (const e of readdirSync(d, { withFileTypes: true })) {
				const f = path.join(d, e.name);
				if (e.isDirectory()) { if (e.name !== "settings" && e.name !== "ai-elements") walk(f); } else if (f.endsWith(".tsx")) {
					readFileSync(f, "utf8").split(/\r?\n/).forEach((l, i) => { if (/<(h[23]|summary)[^>]*uppercase/.test(l)) bad.push(`${e.name}:${i + 1}`); });
				}
			}
		};
		walk(dir);
		assert.deepEqual(bad, []);
	});
});

describe("due reviews show on the landing page", () => {
	it("one quiet line under Next due, only when reviews are due, reusing the review count", () => {
		const src = readFileSync(path.join(import.meta.dirname, "../components/today-view.tsx"), "utf8");
		assert.match(src, /due !== null && due > 0 && \(\s*<p[^>]*data-testid="today-review-due"/);
		assert.ok(src.indexOf('data-testid="today-next-due"') < src.indexOf('data-testid="today-review-due"'), "below the Now/Next lines");
		assert.match(src, /today-review-due-go[\s\S]{0,40}|router\.push\("\/review"\)[^]*today-review-due-go/);
	});
});
