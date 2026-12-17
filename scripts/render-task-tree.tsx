// Draws the task tree panel from sample lessons into static HTML pages (no server, no :3000) so it can be screenshotted.
//   node node_modules/tsx/dist/cli.mjs scripts/render-task-tree.tsx <outDir>
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { TaskTreeBody } from "../components/task-tree-panel.tsx";
import { taskTreeView } from "../src/core/task-tree.ts";
import { LAB_DETOURS, LAB_LESSON, LAB_WORK, PAPER_DETOURS, PAPER_LESSON, PAPER_WORK } from "../tests/fixtures/task-tree-samples.ts";

const out = process.argv[2] ?? ".";
mkdirSync(out, { recursive: true });
const css = readFileSync("app/globals.css", "utf8");
const a = css.indexOf("/* ===== task tree");
const b = css.indexOf("/* ===== end task tree");
const treeCss = css.slice(a, b);
const chat = (title: string, bits: string[]) => `<div class="chat"><div class="top">${title}</div><div class="col">${bits.map((x) => `<p>${x}</p>`).join("")}</div></div>`;
const page = (dark: boolean, left: string, body: string) => `<!doctype html><html class="${dark ? "dark" : ""}"><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Newsreader:ital,wght@0,400;0,500;1,400&family=Source+Sans+3:wght@400;500;600&family=JetBrains+Mono:wght@400&display=swap" rel="stylesheet">
<style>
:root { --font-prose: "Source Sans 3", sans-serif; --font-newsreader: "Newsreader"; }
html, body { margin: 0; height: 100%; background: ${dark ? "#141414" : "#fbfaf8"}; color: ${dark ? "#e6e6e6" : "#1f1f1f"}; font: 16px/1.55 "Source Sans 3", sans-serif; }
.wrap { display: flex; height: 100vh; }
.chat { flex: 1; min-width: 0; }
.chat .top { height: 48px; display: flex; align-items: center; padding: 0 28px; font: 13px "JetBrains Mono", monospace; color: #8a8a8a; border-bottom: 1px solid ${dark ? "#262626" : "#e2dfd8"}; }
.chat .col { max-width: 640px; margin: 26px auto; padding: 0 28px; }
.tt { display: flex; width: 380px; border-left: 1px solid ${dark ? "#262626" : "#e2dfd8"}; }
${treeCss}
</style></head><body><div class="wrap">${left}<aside class="tt" aria-label="Where you are in this task">${body}</aside></div></body></html>`;

const paper = taskTreeView({ lesson: PAPER_LESSON, work: PAPER_WORK, detours: PAPER_DETOURS });
const lab = taskTreeView({ lesson: LAB_LESSON, work: LAB_WORK, detours: LAB_DETOURS });
const scenes: [string, boolean, string, ReturnType<typeof taskTreeView>][] = [
	["paper-dark", true, "Mobile Robots / Assignment 2", paper],
	["lab-dark", true, "AI course / Lab 2", lab],
	["paper-light", false, "Mobile Robots / Assignment 2", paper],
];
for (const [name, dark, title, view] of scenes) {
	const html = page(dark, chat(title, ["Two for two. The maze one is worth a careful look.", "Same search for mapping a room."]), renderToStaticMarkup(<TaskTreeBody view={view} width={380} />));
	writeFileSync(path.join(out, `${name}.html`), html);
}
console.log(`wrote ${scenes.length} pages to ${out}`);
