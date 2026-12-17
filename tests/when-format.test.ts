/** NOTEPAD 84: times are 24 h and dates day-first unless the browser is a non-US locale, which is then used. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickLocale, fmtTime, fmtDate } from "../src/core/when.ts";

describe("when", () => {
	it("en-US (or nothing) becomes en-GB; any other locale is kept", () => {
		assert.equal(pickLocale(["en-US", "en"]), "en-GB");
		assert.equal(pickLocale([]), "en-GB");
		assert.equal(pickLocale(["sv-SE", "en-US"]), "sv-SE");
		assert.equal(pickLocale(["en-GB"]), "en-GB");
	});
	it("time is 24 h, never AM/PM, in every locale", () => {
		const t = new Date(2026, 11, 15, 21, 5).getTime();
		for (const l of ["en-US", "sv-SE", "en-GB"]) assert.match(fmtTime(t, [l]), /^21[:.]05$/);
		assert.doesNotMatch(fmtTime(new Date(2026, 11, 15, 9, 0).getTime(), ["en-US"]), /AM|PM/i);
		assert.match(fmtTime(new Date(2026, 11, 15, 9, 0).getTime(), ["en-US"]), /^09[:.]00$/);
	});
	it("a date puts the day before the month for a US browser", () => {
		const d = new Date(2026, 11, 15).getTime();
		assert.match(fmtDate(d, { weekday: "short", day: "numeric", month: "short" }, ["en-US"]), /15 Dec/);
	});
});

import { fmtDue } from "../src/core/when.ts";
describe("fmtDue", () => {
	const now = new Date(2026, 10, 7, 13, 0).getTime();
	it("names the real date and whole days, never decimals", () => {
		assert.equal(fmtDue(new Date(2026, 10, 13, 17, 0).getTime(), 6.1, now, ["en-GB"]), "due Fri 13 Nov, in 6 days");
		assert.equal(fmtDue(new Date(2026, 10, 7, 23, 0).getTime(), 0.4, now, ["en-GB"]), "due today");
		assert.equal(fmtDue(new Date(2026, 10, 8, 9, 0).getTime(), 0.9, now, ["en-GB"]), "due tomorrow (Sun 8 Nov)");
		assert.equal(fmtDue(new Date(2026, 10, 6, 10, 0).getTime(), 0.1, now, ["en-GB"]), "was due Fri 6 Nov");
		assert.equal(fmtDue(undefined, undefined, now), undefined);
	});
});
