// Memory guard: a 300 MB zip goes through the whole pipeline (client chunking, staging on disk, unpacking from disk)
// and the process's peak RSS must stay near one chunk plus one zip entry, nowhere near the file's size.
// Own file so the process high-water mark (resourceUsage().maxRSS) is not set by other tests.
import "./helpers/private-data.ts";
import { it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { GET, POST, PUT } from "../app/api/library/upload/route.ts";
import { postUpload } from "../components/upload-files.ts";
import { listDocs } from "../src/store/library.ts";
import { writeStoredZip } from "./helpers/make-zip.ts";

const MB = 1024 * 1024;

it("a 300 MB zip uploads and unpacks with peak RSS growth far below its size", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mem-"));
	try {
		const file = path.join(dir, "course.zip");
		// 29 x 10 MB entries the library refuses to read (.exe: unpacked, then skipped) plus one real text file.
		const text = Buffer.from("Eigenvalues of a square matrix are found from the characteristic polynomial.\n".repeat(200));
		const entries = [
			{ name: "course/notes.txt", size: text.length, fill: () => text },
			...Array.from({ length: 29 }, (_, i) => ({ name: `course/blob${i}.exe`, size: 10 * MB })),
		];
		const total = writeStoredZip(file, entries);
		assert.ok(total >= 290 * MB, `zip is ${Math.round(total / MB)} MB`);
		global.gc?.();
		const before = process.resourceUsage().maxRSS; // KB, process high-water mark
		const blob = await fs.openAsBlob(file); // file-backed: slices are read from disk on demand
		let maxPut = 0;
		const real = { GET, POST, PUT };
		const api = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const method = init?.method ?? "GET";
			if (method === "PUT") maxPut = Math.max(maxPut, (init!.body as Blob).size);
			const req = new Request(new URL(String(input), "http://x"), init);
			return real[method as "GET" | "POST" | "PUT"](req);
		}) as typeof fetch;
		const out = await postUpload({ folder: "memtest" }, [{ file: blob as unknown as File, rel: "course.zip" }], { fetchImpl: api });
		const peak = process.resourceUsage().maxRSS;
		const growthMb = Math.round((peak - before) / 1024);
		console.log(`300 MB zip (${Math.round(total / MB)} MB): peak RSS ${Math.round(peak / 1024)} MB, growth ${growthMb} MB, largest request ${Math.round(maxPut / MB)} MB`);
		assert.equal(listDocs("memtest").length, 1, out.lines.join(" | "));
		assert.ok(maxPut <= 8 * MB, "no request carries more than one chunk");
		assert.ok(growthMb < 150, `peak RSS grew ${growthMb} MB for a ${Math.round(total / MB)} MB upload`);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
