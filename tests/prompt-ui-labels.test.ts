/**
 * Guard (12 Nov audit): a prompt may name only parts of the app that exist. The tutor told the learner to "press + Course in
 * the sidebar" and described a know-check that had been removed; both sent them looking for a button that was not there.
 * 1. Labels known to be gone never appear in a prompt (add to REMOVED when a control is removed).
 * 2. Every sidebar entry the app prompt lists is rendered by some component, and every quoted or backticked UI label in that
 *    file (button, menu and section words) is found in the components' text.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const walk = (dir: string, ext: RegExp): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === "node_modules" || e.name === ".next" ? [] : walk(path.join(dir, e.name), ext)) : ext.test(e.name) ? [path.join(dir, e.name)] : []);
const prompts = walk(path.join(root, "src/agent/prompts"), /\.md$/).map((f) => ({ f: path.relative(root, f), text: fs.readFileSync(f, "utf8") }));
const ui = [...walk(path.join(root, "components"), /\.tsx?$/), ...walk(path.join(root, "app"), /\.tsx$/)].map((f) => fs.readFileSync(f, "utf8")).join("\n").toLowerCase();

const REMOVED = [/\+\s*course\b/i, /know-check \(start/i, /mark topics yourself/i, /press new course in the sidebar/i];

describe("prompts name only what the app has", () => {
	it("no label of a removed control", () => {
		for (const p of prompts) for (const re of REMOVED) assert.doesNotMatch(p.text, re, `${p.f} names a control that is gone: ${re}`);
	});
	it("the sidebar entries the app prompt lists are rendered by a component", () => {
		const app = prompts.find((p) => p.f.endsWith("17-the-app.md"))!;
		const line = app.text.split("\n").find((l) => l.startsWith("Sidebar:"))!;
		assert.ok(line, "the app prompt has a Sidebar line");
		const items = line.slice("Sidebar:".length).replace(/\([^)]*\)/g, "").split(/[;,]/).map((s) => s.replace(/\band\b.*$/i, "").trim()).filter((s) => /^[A-Z][A-Za-z ]+$/.test(s));
		assert.ok(items.length >= 6, "found the entries");
		for (const i of items) {
			if (/^Courses( and their chats)?$/.test(i)) continue; // a heading made from data
			assert.ok(ui.includes(i.toLowerCase()), `the app prompt lists "${i}" in the sidebar but no component renders that text`);
		}
	});
	it("quoted or backticked button, menu and section labels in the app prompt exist in a component", () => {
		const app = prompts.find((p) => p.f.endsWith("17-the-app.md"))!;
		const labels = [...app.text.matchAll(/(?:button|menu|tab|section|toggle)\s+[“"]([A-Z][^”"]{2,30})[”"]|[“"]([A-Z][^”"]{2,30})[”"]\s+(?:button|menu|tab|section|toggle)/g)].map((m) => (m[1] ?? m[2])!);
		for (const l of labels) assert.ok(ui.includes(l.toLowerCase()), `the app prompt names "${l}" but no component renders it`);
	});
});
