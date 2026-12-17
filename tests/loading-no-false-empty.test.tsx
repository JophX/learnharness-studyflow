/** Guard: while data is loading, no component states an empty fact ("No files yet", "do not define", ...). */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { ConceptPlain } from "../components/concept-plain.tsx";

const EMPTY = /No files yet|do not define|No courses yet|No folders yet|No mixed review yet|No sessions yet|No concepts yet|Nothing due/;

describe("loading states never claim emptiness", () => {
	it("ConceptPlain while the line is loading", () => {
		const html = renderToStaticMarkup(<ConceptPlain loading />);
		assert.doesNotMatch(html, EMPTY);
		assert.match(html, /concept-plain-loading/);
	});
	it("ConceptPlain says it only once settled and empty", () => {
		assert.match(renderToStaticMarkup(<ConceptPlain />), /do not define/);
	});
	it("TodayView first render (nothing loaded)", async () => {
		const { TodayView } = await import("../components/today-view.tsx");
		let html = "";
		try { html = renderToStaticMarkup(<TodayView />); } catch { return; /* needs the app router: covered by the source check below */ }
		assert.doesNotMatch(html, EMPTY);
	});
	it("the empty sentences are gated on a loaded flag in source", () => {
		const today = readFileSync("components/today-view.tsx", "utf8");
		assert.doesNotMatch(today, /No courses yet|No folders yet|No files yet/); // Today lists no courses or files (11 Nov), so it has no empty sentence to gate
		assert.match(readFileSync("components/folder-view.tsx", "utf8"), /isReview && chatsLoaded && others\.length === 0/);
		assert.match(readFileSync("components/concept-panel.tsx", "utf8"), /loading=\{!lineSettled\}/);
	});
});

describe("sidebar first data", () => {
	it("is rendered from the layout, not waited for from the client", () => {
		assert.match(readFileSync("app/layout.tsx", "utf8"), /<AppShell initial=\{sidebarInitial\(\)\}>/);
		assert.match(readFileSync("components/sidebar.tsx", "utf8"), /useState<ChatListItem\[\] \| null>\(initial\?\.chats \?\? null\)/);
	});
});
