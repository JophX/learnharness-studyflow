import assert from "node:assert/strict";
import { test } from "node:test";
import { dateLabel, dayPart, nowHeader, whenLabel } from "../src/core/when.ts";

const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime();

test("dayPart boundaries", () => {
	assert.deepEqual([0, 4, 5, 11, 12, 16, 17, 21, 22, 23].map(dayPart), ["night", "night", "morning", "morning", "afternoon", "afternoon", "evening", "evening", "night", "night"]);
});

test("00:45: the 15:15 block is today, this afternoon, 14 h 30 min away, never tonight", () => {
	const now = new Date(2026, 10, 11, 0, 45);
	assert.equal(whenLabel(at(11, 15, 15), at(11, 19, 5), now), "Wed 11 Nov 15:15–19:05 (today, this afternoon, starts in 14 h 30 min)");
	assert.match(nowHeader(now), /Wednesday 11 November 2026, 00:45 \(night\)\. It is after midnight/);
});

test("14:00 and 23:30", () => {
	const n14 = new Date(2026, 10, 11, 14, 0);
	assert.equal(whenLabel(at(11, 15, 15), at(11, 19, 5), n14), "Wed 11 Nov 15:15–19:05 (today, this afternoon, starts in 1 h 15 min)");
	assert.equal(whenLabel(at(11, 13, 0), at(11, 15, 0), n14), "Wed 11 Nov 13:00–15:00 (today, this afternoon, in progress, ends in 1 h)");
	assert.equal(whenLabel(at(11, 9, 0), at(11, 10, 0), n14), "Wed 11 Nov 09:00–10:00 (today, ended 4 h ago)");
	const n23 = new Date(2026, 10, 11, 23, 30);
	assert.equal(whenLabel(at(12, 9, 0), at(12, 10, 0), n23), "Thu 12 Nov 09:00–10:00 (tomorrow morning, starts in 9 h 30 min)");
	assert.doesNotMatch(nowHeader(n23), /after midnight/);
});

test("in N days, past, multi-day", () => {
	const now = new Date(2026, 10, 11, 14, 0);
	assert.match(whenLabel(at(13, 13, 0), at(13, 15, 0), now), /^Fri 13 Nov 13:00–15:00 \(in 2 days, starts in 47 h\)$/);
	assert.match(whenLabel(at(9, 13, 0), at(9, 15, 0), now), /\(2 days ago, ended 47 h ago\)$/);
	assert.match(whenLabel(at(11, 22, 0), at(12, 8, 0), now), /^Wed 11 Nov 22:00 – Thu 12 Nov 08:00 \(today, tonight, starts in 8 h\)$/);
});

test("dateLabel", () => {
	const now = new Date(2026, 10, 11, 0, 45);
	assert.equal(dateLabel("2026-11-13", now), "Fri 13 Nov (in 2 days)");
	assert.equal(dateLabel("2026-11-11", now), "Wed 11 Nov (today)");
	assert.equal(dateLabel("2026-11-12", now), "Thu 12 Nov (tomorrow)");
	assert.equal(dateLabel("2026-11-10", now), "Tue 10 Nov (yesterday)");
	assert.equal(dateLabel("soon", now), "soon");
});
