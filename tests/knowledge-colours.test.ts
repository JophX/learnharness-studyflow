/** Guard (X8): knowledge colours are defined once as tokens (the map legend's), and the app's dots and bars use them, not raw emerald/sky/amber. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("knowledge colours", () => {
	it("tokens exist", () => {
		const css = read("app/globals.css");
		for (const k of ["none", "learning", "solid", "shaky"]) assert.match(css, new RegExp(`--know-${k}: #`));
	});
	it("dots, bars, atlas and reader marks use the tokens", () => {
		for (const f of ["components/concept-panel.tsx", "components/readiness-bar.tsx", "components/concept-atlas.tsx", "components/doc-reader.tsx"]) {
			const src = read(f);
			assert.match(src, /know-solid/, f);
			assert.doesNotMatch(src, /(?:bg|fill|decoration)-(?:emerald|sky|amber)-500/, f);
		}
	});
});
