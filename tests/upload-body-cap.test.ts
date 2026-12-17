// Guard (6 Nov): uploads have no size cap. A file travels in small chunks that are appended to a staging file on disk
// (src/server/uploads.ts), so no request ever carries more than one chunk and memory per request is bounded by the chunk size.
// The earlier 26 MB proxy cap silently truncated 26-60 MB uploads; the only limit left is free disk space.
import "./helpers/private-data.ts";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as library from "../src/store/library.ts";
import * as importer from "../src/server/library-import.ts";
import { MAX_IMPORT_BODY_BYTES } from "../lib/notes-import-limits.ts";
import { GET, POST, PUT } from "../app/api/library/upload/route.ts";
import { appendChunk, CHUNK_BYTES, finishUpload, MAX_CHUNK_BYTES, startUpload, sweepStaging, UploadError } from "../src/server/uploads.ts";
import { postUpload, UPLOAD_CHUNK_BYTES } from "../components/upload-files.ts";
import { zipEntries, zipFileSource } from "../src/store/library.ts";
import { PATHS } from "../config.ts";
import { writeStoredZip } from "./helpers/make-zip.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-upload-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** The browser's fetch, answered straight by the route handlers; records every request body size. */
function routeFetch(log: { method: string; bytes: number }[] = [], hook?: (n: number) => void): typeof fetch {
	let puts = 0;
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		if (method === "PUT") { hook?.(++puts); log.push({ method, bytes: (init!.body as Blob).size }); }
		const req = new Request(new URL(String(input), "http://x"), init);
		return method === "PUT" ? PUT(req) : method === "POST" ? POST(req) : GET(req);
	}) as typeof fetch;
}

const textFile = (name: string, kb: number) => ({ file: new File([("Eigenvalues of a square matrix are found from the characteristic polynomial.\n").repeat(Math.ceil((kb * 1024) / 70))], name), rel: name });

describe("no size cap: chunked uploads", () => {
	it("limits: a chunk fits in the (small) proxy body limit, and the library has no file or zip cap", () => {
		assert.ok(UPLOAD_CHUNK_BYTES === CHUNK_BYTES && CHUNK_BYTES <= MAX_CHUNK_BYTES);
		assert.ok(MAX_CHUNK_BYTES < MAX_IMPORT_BODY_BYTES, "a chunk plus headers is far below the proxy limit");
		const cfg = fs.readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
		assert.match(cfg.split("\n").find((l) => l.includes("proxyClientMaxBodySize"))!, /MAX_IMPORT_BODY_BYTES/);
		assert.ok(!("MAX_DOC_BYTES" in library) && !("MAX_ZIP_BYTES" in importer));
	});

	it("the client sends every file on its own, in chunks; no request carries more than one chunk", async () => {
		const log: { method: string; bytes: number }[] = [];
		const out = await postUpload({ folder: "chunky" }, [textFile("a.txt", 350), textFile("b.txt", 120)], { fetchImpl: routeFetch(log), chunkBytes: 100_000 });
		assert.ok(log.length >= 5 && log.every((r) => r.bytes <= 100_000), JSON.stringify(log));
		assert.equal(out.added.length, 2, out.lines.join(" | "));
		const src = fs.readFileSync(new URL("../components/upload-files.ts", import.meta.url), "utf8");
		assert.ok(!/form\.append\("files"/.test(src) && !/FormData/.test(src), "no multipart body that could carry several files");
	});

	it("a dropped connection resumes from the server's offset and the file still lands whole", async () => {
		let failed = false;
		const base = routeFetch();
		const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
			if (init?.method === "PUT" && !failed && String(input).includes("offset=100000")) { failed = true; throw new TypeError("network down"); }
			return base(input, init);
		}) as typeof fetch;
		const item = textFile("resume.txt", 300);
		const out = await postUpload({ folder: "chunky" }, [item], { fetchImpl: flaky, chunkBytes: 100_000 });
		assert.ok(failed && out.added.length === 1, out.lines.join(" | "));
		const doc = library.listDocs("chunky").find((d) => d.fileName === "resume.txt")!;
		assert.equal(fs.statSync(library.docFile(doc.id)!.file).size, item.file.size, "every byte arrived exactly once");
	});

	it("a chunk at the wrong offset is answered with the right one; an incomplete file is never imported", () => {
		const { id } = startUpload({ folder: "chunky", name: "x.txt", size: 10 });
		appendChunk(id, 0, new Uint8Array(4));
		assert.throws(() => appendChunk(id, 0, new Uint8Array(4)), (e: unknown) => e instanceof UploadError && e.status === 409 && e.offset === 4);
		assert.throws(() => appendChunk(id, 4, new Uint8Array(20)), /More bytes arrived/);
		return assert.rejects(finishUpload(id), (e: unknown) => e instanceof UploadError && e.status === 409 && e.offset === 4 && /incomplete.*nothing was added/.test(e.message));
	});

	it("a cut-off chunk fails loudly and appends nothing", async () => {
		const { id } = startUpload({ folder: "chunky", name: "y.txt", size: 100 });
		const res = await PUT(new Request(`http://x/api/library/upload?id=${id}&offset=0`, { method: "PUT", body: new Uint8Array(10), headers: { "content-length": "50" } }));
		assert.equal(res.status, 400);
		assert.match(((await res.json()) as { error: string }).error, /cut off/);
		assert.equal((await (await GET(new Request(`http://x/api/library/upload?id=${id}`))).json() as { offset: number }).offset, 0);
	});

	it("a chunk over the per-request bound is refused", async () => {
		const { id } = startUpload({ folder: "chunky", name: "z.txt", size: MAX_CHUNK_BYTES + 10 });
		const res = await PUT(new Request(`http://x/api/library/upload?id=${id}&offset=0`, { method: "PUT", body: new Uint8Array(MAX_CHUNK_BYTES + 1) }));
		assert.equal(res.status, 413);
	});

	it("the only limit is free disk, and the refusal says how much is needed and how much is free", () => {
		assert.throws(() => startUpload({ folder: "chunky", name: "big.zip", size: 5 * 1024 ** 3 }, () => 1024 ** 3), (e: unknown) => e instanceof UploadError && e.status === 507 && /needs about .* GB and 1\.0 GB is free/.test(e.message));
		assert.doesNotThrow(() => startUpload({ folder: "chunky", name: "huge.zip", size: 300 * 1024 ** 3 }, () => 1024 ** 4));
	});

	it("abandoned staging files are removed after a day, fresh ones are kept", () => {
		const old = startUpload({ folder: "chunky", name: "old.txt", size: 5 });
		const fresh = startUpload({ folder: "chunky", name: "fresh.txt", size: 5 });
		const dir = (id: string) => path.join(PATHS.data, "uploads-staging", id);
		const past = new Date(Date.now() - 25 * 3600 * 1000);
		fs.utimesSync(path.join(dir(old.id), "data"), past, past);
		fs.utimesSync(dir(old.id), past, past);
		assert.ok(sweepStaging() >= 1);
		assert.ok(!fs.existsSync(dir(old.id)) && fs.existsSync(dir(fresh.id)));
	});

	it("a zip is read from disk entry by entry, the same as from a buffer", () => {
		const file = path.join(tmp, "two.zip");
		writeStoredZip(file, [{ name: "a/one.txt", size: 100 }, { name: "a/two.txt", size: 2_500_000 }]);
		const fd = fs.openSync(file, "r");
		try {
			const fromDisk = [...zipEntries(zipFileSource(fd, fs.fstatSync(fd).size))].map((e) => [e.name, e.size, e.read()!.length]);
			const fromBuffer = [...zipEntries(fs.readFileSync(file))].map((e) => [e.name, e.size, e.read()!.length]);
			assert.deepEqual(fromDisk, fromBuffer);
			assert.deepEqual(fromDisk, [["a/one.txt", 100, 100], ["a/two.txt", 2_500_000, 2_500_000]]);
		} finally { fs.closeSync(fd); }
	});
});
