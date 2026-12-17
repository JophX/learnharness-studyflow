/**
 * D03 inputs: the room (free and exam-preparation minutes per date) and the slack (days the start can slip) that
 * `chooseMove` needs, computed from StudyFlow's day stream and a piece of work. Pure; hand-made streams.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as nr from "../src/core/need-room.ts";
import { chooseMove, withNeedBy } from "../src/core/need-by.ts";

const NOW = new Date(2026, 10, 5, 8, 0);
const at = (d: number, h: number, m = 0) => new Date(2026, 10, 5 + d, h, m).getTime();
const day = (n: number) => { const d = new Date(2026, 10, 5 + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

describe("room from the day stream", () => {
	it("an empty day gives the waking window, capped by the anti-cramming limit", () => {
		const r = nr.roomFromStream([], NOW, { days: 2 });
		assert.deepEqual(r, [{ date: day(0), minutes: nr.MAX_FREE_PER_DAY, exam: false }, { date: day(1), minutes: nr.MAX_FREE_PER_DAY, exam: false }]);
	});
	it("busy blocks take their time out; overlapping blocks count once", () => {
		const blocks = [
			{ startMs: at(1, 8), endMs: at(1, 22), kind: "lecture" as const },
			{ startMs: at(1, 9), endMs: at(1, 10), kind: "study" as const },
		];
		const r = nr.roomFromStream(blocks, NOW, { days: 2 }).filter((x) => x.date === day(1));
		// window 07:20-23:20 = 960 min; busy 08:00-22:00 = 840; free 120 (7:20-8:00 = 40, 22:00-23:20 = 80)
		assert.deepEqual(r, [{ date: day(1), minutes: 120, exam: false }]);
	});
	it("today only counts from now", () => {
		const r = nr.roomFromStream([], new Date(2026, 10, 5, 22, 0), { days: 1 });
		assert.deepEqual(r, [{ date: day(0), minutes: 80, exam: false }]);
	});
	it("exam-preparation blocks are exam room, separate from free time", () => {
		const blocks = [{ startMs: at(1, 10), endMs: at(1, 11, 30), kind: "study" as const, examPrep: true }];
		const r = nr.roomFromStream(blocks, NOW, { days: 2 }).filter((x) => x.date === day(1));
		assert.deepEqual(r.sort((a, b) => Number(a.exam) - Number(b.exam)), [{ date: day(1), minutes: nr.MAX_FREE_PER_DAY, exam: false }, { date: day(1), minutes: 90, exam: true }]);
	});
	it("a day with no time left gives no entry; a block outside the window is ignored", () => {
		const blocks = [{ startMs: at(1, 0), endMs: at(1, 23, 59), kind: "other" as const }];
		assert.deepEqual(nr.roomFromStream(blocks, NOW, { days: 2 }).filter((x) => x.date === day(1)), []);
	});
});

describe("slack", () => {
	it("is the days between the start and the last day the remaining hours still fit", () => {
		// 4 h = 240 min = 2 days at 120/day; due in 10 days, start in 3: 10 - 3 - 2 = 5
		assert.equal(nr.slackDays({ remainingHours: 4, daysLeft: 10 }, 3), 5);
	});
	it("never negative, and no hours means the whole stretch", () => {
		assert.equal(nr.slackDays({ remainingHours: 40, daysLeft: 4 }, 3), 0);
		assert.equal(nr.slackDays({ daysLeft: 10 }, 3), 7);
		assert.equal(nr.slackDays({}, 3), 0);
	});
});

describe("feeds chooseMove", () => {
	const sk = (id: string, requires: string[] = []) => ({ id, statement: id, concepts: [], requires, plannedMin: 30, examWeight: 0.1, depth: "working" as const });
	const plan = { modules: [{ id: "a", title: "A", skills: [sk("a1"), sk("a2", ["a1"])] }] } as never;
	const work = withNeedBy({ unit: "w", eventId: "hw", kind: "work", title: "HW", date: day(10), docs: [], skills: ["a2"] }, { firstBlock: day(3) });
	it("exam-block room before the start: reorder", () => {
		const room = nr.roomFromStream([{ startMs: at(1, 10), endMs: at(1, 12), kind: "study", examPrep: true }], NOW, { days: 3 });
		assert.equal(chooseMove({ plan, work, held: new Set(), now: NOW, slackDays: 2, room }).move, "reorder");
	});
	it("no exam blocks but free days: due", () => {
		const room = nr.roomFromStream([], NOW, { days: 3 });
		assert.equal(chooseMove({ plan, work, held: new Set(), now: NOW, slackDays: 2, room }).move, "due");
	});
});
