import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { layoutAtlas, wrapLabel } from "../components/concept-atlas.tsx";

describe("concept page polish", () => {
	it("labels wrap and keep every word (no ellipsis)", () => {
		for (const n of ["memory access patterns", "alignment requirements", "cpu cache fundamentals", "a", "supercalifragilisticexpialidocious thing"]) {
			assert.equal(wrapLabel(n, 16).join(" "), n);
		}
		assert.deepEqual(wrapLabel("memory access patterns", 16), ["memory access", "patterns"]);
		assert.ok(!fs.readFileSync("components/concept-atlas.tsx", "utf8").includes("…`"));
	});
	it("a neighbour's course with no known title is not shown by its slug", () => {
		assert.ok(!/folderTitle \?\? slug/.test(fs.readFileSync("components/concept-panel.tsx", "utf8")));
	});
	it("labels keep the app's size and never overlap at any box size", () => {
		const src = fs.readFileSync("components/concept-atlas.tsx", "utf8");
		assert.ok(/viewBox=\{`0 0 \$\{width\} \$\{height\}`\}/.test(src) && src.includes("ResizeObserver"), "viewBox = measured box, so text is never scaled");
		const names = ["alignment requirement", "cpu cache fundamentals", "prefetching", "memory access patterns", "cache line", "spatial locality", "temporal locality", "tlb", "paging"];
		const roles = ["needs", "needs", "uses", "leads-to", "leads-to", "related", "related", "contrast", "same-as"] as const;
		const concept = { name: "cache", links: names.map((other, i) => ({ other, role: roles[i] })) } as never;
		for (const [w, h] of [[400, 340], [640, 420], [900, 560], [1400, 560]] as const) {
			const ns = layoutAtlas(concept, w, h);
			assert.equal(ns.length, names.length);
			for (const n of ns) assert.ok(n.box.x0 >= 0 && n.box.x1 <= w && n.box.y0 >= 0 && n.box.y1 <= h, `${n.name} inside ${w}x${h}`);
			for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
				const a = ns[i]!.box, b = ns[j]!.box;
				assert.ok(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0, `${ns[i]!.name} / ${ns[j]!.name} overlap at ${w}x${h}`);
			}
		}
	});
});
