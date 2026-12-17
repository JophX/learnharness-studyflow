import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

if (!process.env.LH_DATA_DIR) process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-search-exact-"));

const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { searchLibrary } = await import("../src/server/library-search.ts");

describe("search ranks the word itself above words that share its stem", () => {
	it("'pointer' finds pointer pages before 'points' pages in English notes", async () => {
		const folder = ensureFolder("Exact word course");
		const add = (fileName: string, text: string) => library.addDocument({ folder, fileName, bytes: new TextEncoder().encode(text) });
		await add("rules.md", "# Assignment rules\n\nThe assignment gives 10 points. Late work loses points. Each task is worth 5 points and the exam gives 50 points in total. Bonus points count too.\n");
		await add("lecture.md", "# Memory\n\nA pointer can be null, so check the pointer before you use it.\n");
		const r = searchLibrary("pointer");
		assert.ok(r.hits.length >= 1);
		assert.match(r.hits[0]!.snippet, /pointer/i);
		assert.ok(r.hits[0]!.words.includes("pointer"));
		const firstPoints = r.hits.findIndex((h) => /points/.test(h.snippet) && !/pointer/.test(h.snippet));
		assert.ok(firstPoints === -1, "a page that only says 'points' is not a hit for 'pointer'");
	});
});
