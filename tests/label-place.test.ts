import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupDocPlaces } from "../src/core/doc-places.ts";
import { placeLabel, type Clash } from "../src/core/label-place.ts";

describe("groupDocPlaces", () => {
	it("lists each document once with its pages together", () => {
		const d = (doc: string, page?: number) => ({ doc, docTitle: doc === "a" ? "compendium" : "slides", folderTitle: "PRESTANDA", ...(page ? { page } : {}) });
		const out = groupDocPlaces([d("a", 94), d("a", 101), d("a", 3), d("a", 94), d("b", 7), d("a", 100)]);
		assert.deepEqual(out, ['"compendium" (PRESTANDA, pp. 3, 94, 100, 101)', '"slides" (PRESTANDA, p. 7)']);
	});
	it("a document with no pages has none shown, and only maxDocs documents are listed", () => {
		assert.deepEqual(groupDocPlaces([{ doc: "a", docTitle: "x", folderTitle: "F" }]), ['"x" (F)']);
		assert.equal(groupDocPlaces(Array.from({ length: 9 }, (_, i) => ({ doc: String(i), docTitle: "t", folderTitle: "F" }))).length, 4);
	});
});

describe("placeLabel", () => {
	const taken: { x0: number; y0: number; x1: number; y1: number }[] = [{ x0: 0, y0: 0, x1: 100, y1: 14 }];
	const clash: Clash = (x0, y0, w, h) => taken.some((p) => x0 < p.x1 && x0 + w > p.x0 && y0 < p.y1 && y0 + h > p.y0);
	it("an ordinary label that collides is dropped", () => assert.equal(placeLabel(clash, 10, 2, 60, 14, false), null));
	it("a lit-chain label is moved aside", () => {
		const at = placeLabel(clash, 10, 2, 60, 14, true)!;
		assert.ok(at && !clash(at.x0, at.y0, 60, 14));
	});
	it("a lit-chain label is placed even when everything around it is taken", () => {
		assert.deepEqual(placeLabel(() => true, 5, 6, 60, 14, true), { x0: 5, y0: 6 });
	});
});
