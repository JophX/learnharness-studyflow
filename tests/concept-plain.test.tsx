import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConceptPlain, linkLabeller } from "../components/concept-plain.tsx";

const concept = {
	name: "Parameter",
	state: "planned",
	links: [
		{ other: "Function", how: "", role: "needs" },
		{ other: "Argument", how: "", role: "contrast" },
		{ other: "Noise", how: "", role: "needs", evidence: "statistical" },
	],
	docs: [{ doc: "a", docTitle: "A", folder: "f", folderTitle: "F", section: "s", snippet: "x" }, { doc: "b", docTitle: "B", folder: "f", folderTitle: "F", section: "s", snippet: "y" }],
} as never;

describe("ConceptPlain", () => {
	it("says only what it is: one sentence, nothing about links, counts or state", () => {
		const html = renderToStaticMarkup(<ConceptPlain concept={concept} definition="A parameter is a named input of a function. It is bound at call time." definedIn="Intro" />);
		assert.match(html, /A parameter is a named input of a function\./);
		assert.doesNotMatch(html, /bound at call time/);
		assert.doesNotMatch(html, /you need|Do not mix it up|comes up in|have not studied|Noise|<button/);
	});
	it("shows the gloss as the definition without an internal tag, and never the suggested links", () => {
		const c = { ...(concept as object), links: [{ other: "TF buffer", how: "", role: "contrast", evidence: "suggested" }] } as never;
		const html = renderToStaticMarkup(<ConceptPlain concept={c} gloss="A cache of address translations." />);
		assert.match(html, /A cache of address translations\./);
		assert.doesNotMatch(html, /TF buffer|summary|not confirmed|do not define this term/);
	});
	it("does not render the needs/opens info at all: the panel's lists are the only place it appears", () => {
		const c = { ...(concept as object), links: [{ other: "Function", how: "", role: "needs" }, { other: "Update rule", how: "", role: "leads-to" }] } as never;
		const html = renderToStaticMarkup(<ConceptPlain concept={c} definition="A parameter is a named input of a function." />);
		assert.doesNotMatch(html, /Function first|Update rule|leads on to|To follow it/);
	});
	it("is honest when there is no definition", () => {
		const html = renderToStaticMarkup(<ConceptPlain concept={concept} />);
		assert.match(html, /do not define this term/);
	});
});

import { plainHop } from "../components/concept-plain.tsx";
describe("plainHop", () => {
	it("reads as a sentence with no internal labels", () => {
		assert.equal(plainHop({ from: "A", to: "B", role: "needs", how: "B defines the input" }), "A needs B: B defines the input");
		assert.match(plainHop({ from: "A", to: "B", role: "needs", how: "", evidence: "statistical" }), /often used together with/);
	});
});

import { constellationSummary } from "../components/concept-plain.tsx";
describe("constellationSummary", () => {
	it("says it in plain words, with no jargon", () => {
		assert.equal(constellationSummary({ concepts: 120, shared: 7, cross: 12 }), "120 ideas · 7 in more than one course · 12 links between courses");
		assert.equal(constellationSummary({ concepts: 1, shared: 0, cross: 0 }), "1 idea");
	});
});

describe("linkLabeller", () => {
	const titles = { prestanda: "Prestanda", cg: "Computer Graphics" };
	it("drops a course suffix, never shows a slug", () => {
		const label = linkLabeller(["switch (prestanda)", "compiler", "loop (not a course)"], titles);
		assert.equal(label("switch (prestanda)"), "switch");
		assert.equal(label("compiler"), "compiler");
		assert.equal(label("loop (not a course)"), "loop (not a course)");
	});
	it("keeps the course title, not the slug, when two ideas share a name", () => {
		const label = linkLabeller(["shader (cg)", "shader (prestanda)"], titles);
		assert.equal(label("shader (cg)"), "shader (Computer Graphics)");
		assert.equal(label("shader (prestanda)"), "shader (Prestanda)");
	});
});
