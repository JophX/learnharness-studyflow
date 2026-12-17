/** F-A-14 / NEW-A-01 / NEW-A-02: an empty state is never shown for a read that is pending or failed. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyPlanText } from "../components/studyflow-panel.tsx";

describe("the empty StudyFlow plan line", () => {
	it("never says nothing while a read is pending", () => {
		assert.equal(emptyPlanText("PRESTANDA", { refreshing: true }, false, []), "Reading StudyFlow…");
		assert.equal(emptyPlanText("PRESTANDA", {}, true, []), "Reading StudyFlow…");
		assert.equal(emptyPlanText(undefined, { refreshing: true }, false), "Reading StudyFlow…");
		assert.equal(emptyPlanText("PRESTANDA", {}, false, undefined), "Reading StudyFlow…");
	});
	it("says which parts are not passed when there are no open tasks", () => {
		const t = emptyPlanText("PRESTANDA", {}, false, ["Written exam", "Assignment: String Hash Tables"]);
		assert.match(t, /No open tasks in StudyFlow\. 2 parts are not passed yet: Written exam, Assignment: String Hash Tables\./);
		assert.doesNotMatch(t, /no open work/i);
	});
	it("is plain when nothing is left", () => {
		assert.equal(emptyPlanText("CG", {}, false, []), "No open tasks in StudyFlow for this course.");
	});
});
