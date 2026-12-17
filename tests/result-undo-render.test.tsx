/** F-B-12: after every exam result entry the page shows "Saved: <result>" with Undo and Done, even once the offer has gone. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ResultSavedRow } from "../components/folder-view.tsx";
import fs from "node:fs";

describe("exam result saved row", () => {
	for (const step of ["passed", "failed", "komplettering"] as const) {
		it(`shows Saved, Undo and Done after ${step}`, () => {
			const out = renderToStaticMarkup(<ResultSavedRow folder="matris" saved={{ step, undo: { nodeId: "written_exam", attempt: 1 } }} onDone={() => {}} />);
			assert.match(out, /Saved: /);
			assert.match(out, /folder-result-undo/);
			assert.match(out, /folder-result-ok/);
		});
	}
	it("is owned by the page, outside the chooser the write unmounts", () => {
		const s = fs.readFileSync("components/folder-view.tsx", "utf8");
		assert.match(s, /resultSaved \? <ResultSavedRow/);
	});
});
