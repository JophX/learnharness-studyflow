import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { englishEventTitle } from "../src/core/event-title.ts";

describe("StudyFlow event titles are English (rule 43)", () => {
	it("translates a part that is exactly an event type", () => {
		assert.equal(englishEventTitle("CG · Föreläsning"), "CG · Lecture");
		assert.equal(englishEventTitle("MB · Laboration"), "MB · Lab");
		assert.equal(englishEventTitle("RT1101 · Övning 3"), "RT1101 · Exercise 3");
		assert.equal(englishEventTitle("Handledning"), "Tutorial");
	});
	it("leaves titles with content, and English ones, alone", () => {
		assert.equal(englishEventTitle("Laboration 1: Stabilitet och stegsvar"), "Laboration 1: Stabilitet och stegsvar");
		assert.equal(englishEventTitle("CG · Lecture"), "CG · Lecture");
		assert.equal(englishEventTitle("Study: stabilitet"), "Study: stabilitet");
		assert.equal(englishEventTitle("constructor"), "constructor");
	});
});
