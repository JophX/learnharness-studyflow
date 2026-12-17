import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (f: string) => readFileSync(new URL(`../components/${f}`, import.meta.url), "utf8");
const z = (s: string, marker: string) => {
	const line = s.split("\n").find((l) => l.includes(marker));
	assert.ok(line, marker);
	return Number(/\bz-(\d+)\b/.exec(line)![1]);
};

test("the running session lives in the sidebar, never floating over the page", () => {
	const timer = src("study-timer.tsx");
	assert.doesNotMatch(timer, /fixed/, "no fixed-position pill");
	assert.match(timer, /export function StudyTimerDock/);
	const sidebar = src("sidebar.tsx");
	assert.match(sidebar, /<StudyTimerDock \/>/);
	// Above "Working for you" (ActivitySection) and Settings.
	assert.ok(sidebar.indexOf("<StudyTimerDock />") < sidebar.indexOf("<ActivitySection />"));
	// Closed sidebar: the toggle still shows a session is running.
	assert.match(sidebar, /sidebar-timer-dot/);
});

test("the overlay dismisses on a backdrop click and on Escape", () => {
	for (const f of ["session-overlay.tsx"]) {
		const s = src(f);
		assert.match(s, /useBackdropDismiss\(onClose\)/, f);
		assert.match(s, /\{\.\.\.backdropDismiss\}/, f);
		assert.match(s, /e\.key === "Escape"/, f);
	}
});
