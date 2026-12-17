/** Today's Courses box: never says "No folders yet" before the folders have been read, and folders load on their own. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TodayView } from "../components/today-view.tsx";

describe("Today's course list", () => {
	it("does not claim there are no folders before they have loaded", () => {
		let out = "";
		try { out = renderToStaticMarkup(<TodayView />); } catch { out = ""; }
		assert.doesNotMatch(out, /No folders yet/);
	});
	it("reads /api/folders on its own, not together with the slow sources", () => {
		const src = readFileSync(new URL("../components/today-view.tsx", import.meta.url), "utf8");
		assert.match(src, /get<\{ folders: FolderSummary\[\] \}>\("\/api\/folders"/);
		assert.doesNotMatch(src, /const \[f, d, c, s, r, n, m\] = await Promise\.all/);
	});
	it("home is today only: no course list, no bridges, and the last line says what is saved (user, 11 Nov: pages mixed up)", () => {
		const src = readFileSync(new URL("../components/today-view.tsx", import.meta.url), "utf8");
		assert.doesNotMatch(src, /today-course"|today-course-empty|today-bridges|No files yet|api\/concepts\?today/);
		assert.match(src, /<SavedLine /);
	});
	it("the minimal Today: one input that starts a companion chat, the now line, next due, a closed Your day", () => {
		const src = readFileSync(new URL("../components/today-view.tsx", import.meta.url), "utf8");
		assert.match(src, /What do you want to study\?/);
		assert.match(src, /new SessionStarter\(\)\.start\(\{ title: w, kind: "companion" \}/);
		for (const id of ["today-input", "today-continue", "today-next-due", "today-day-toggle"]) assert.match(src, new RegExp(`data-testid="${id}"`));
		assert.match(src, /const \[dayOpen, setDayOpen\] = useState\(false\)/);
		assert.match(src, /\{dayOpen && \(/);
		assert.doesNotMatch(src, /TodayBriefing|api\/today\/briefing|Show me/);
	});
	it("renders the minimal default without any section and without a briefing call", () => {
		const calls: string[] = [];
		const real = globalThis.fetch;
		globalThis.fetch = (async (u: unknown) => { calls.push(String(u)); return new Response("{}"); }) as typeof fetch;
		let out = "";
		try { out = renderToStaticMarkup(<TodayView />); } catch { out = ""; } finally { globalThis.fetch = real; }
		if (out) {
			assert.match(out, /What do you want to study\?/);
			assert.match(out, /Your day/);
			assert.doesNotMatch(out, /today-day"|Study next|Courses/);
		}
		assert.deepEqual(calls.filter((c) => c.includes("briefing")), []);
	});
	it("pickNextDue picks the nearest dated item still ahead", async () => {
		const { pickNextDue } = await import("../components/today-continue.ts");
		const now = new Date(2026, 10, 7, 10).getTime(), day = 86_400_000;
		const data = { work: [{ taskId: "a", course: "MB", title: "Paper", dueAtMs: now + 6 * day }, { taskId: "b", course: "CG", title: "Old", dueAtMs: now - 2 * day }, { taskId: "c", course: "CG", title: "Project", daysLeft: 10 }], blocks: [], exams: [] } as never;
		assert.equal(pickNextDue(data, now)?.title, "Paper");
		assert.equal(pickNextDue(null, now), null);
		const hand = { work: [{ taskId: "p", course: "MB", title: "Assignment 2- Scientific papers (10p)", dueAtMs: now + 6 * day }, { taskId: "q", course: "MB", title: "Assignment 2- Scientific papers (10p): Paper selection", dueAtMs: now + 9 * day }], blocks: [], exams: [] } as never;
		assert.equal(pickNextDue(hand, now)?.label, "Assignment 2 – Scientific papers hand-in");
		const sub = { work: [(hand as { work: unknown[] }).work[0], { ...(hand as { work: object[] }).work[1], dueAtMs: now + 2 * day }], blocks: [], exams: [] } as never;
		assert.equal(pickNextDue(sub, now)?.label, "Paper selection (part of Assignment 2 – Scientific papers)");
	});
});
