import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

// G03 (C3): every "Settings → X" pointer in learner-visible text names a place that exists. Sections come from the
// real nav (settings-dialog SECTIONS), Agent's sub-groups from agent-section's SettingsGroup labels.
const dialog = fs.readFileSync("components/settings/settings-dialog.tsx", "utf-8");
const agent = fs.readFileSync("components/settings/agent-section.tsx", "utf-8");
const sections = [...dialog.matchAll(/\{ id: "\w+", label: "([^"]+)"/g)].map((m) => m[1]!);
const groups = [...agent.matchAll(/<SettingsGroup label="([^"]+)"/g)].map((m) => m[1]!);

function walk(dir: string, out: string[] = []): string[] {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) walk(p, out);
		else if (/\.(ts|tsx|md)$/.test(e.name)) out.push(p);
	}
	return out;
}

describe("Settings hints resolve (G03)", () => {
	it("the nav has the sections the hints rely on", () => {
		for (const s of ["Providers", "Agent", "StudyFlow"]) assert.ok(sections.includes(s), s);
		for (const g of ["Models", "Tutor abilities"]) assert.ok(groups.includes(g), g);
	});
	it("every 'Settings → …' pointer in src/ and components/ names a real section or group", () => {
		const bad: string[] = [];
		for (const f of [...walk("src"), ...walk("components")]) {
			const text = fs.readFileSync(f, "utf-8");
			for (const m of text.matchAll(/Settings → ([A-Z][^\n"'`.,;)]*)/g)) {
				if (!sections.some((s) => m[1]!.startsWith(s))) { bad.push(`${f}: "${m[0]}"`); continue; }
				const sub = /^Agent → ([A-Z][^\n"'`.,;)]*)/.exec(m[1]!);
				if (sub && !groups.some((g) => sub[1]!.startsWith(g))) bad.push(`${f}: "${m[0]}"`);
			}
			for (const m of text.matchAll(/Settings, Models|Settings → Keys|in Keys\b/g)) bad.push(`${f}: "${m[0]}"`);
		}
		assert.deepEqual(bad, []);
	});
});
