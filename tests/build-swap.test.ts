/** Pure parts of the build-swap script: env parsing and the swap step order, over a fake fs and process layer. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT, WARM_PATHS, firstFolderSlug, liveBuildClash, parseLimits, parseServers, runSwap, serverStartCommand, warmUp } from "../scripts/lib/swap-core.mjs";
import { copyTree, removeTree } from "../scripts/lib/tree.mjs";

describe("parseLimits", () => {
	it("defaults to 77 and 70", () => assert.deepEqual(parseLimits({}), { abort: 77, startMax: 70 }));
	it("reads env, caps abort at 95, ignores junk, start gate never above abort", () => {
		assert.deepEqual(parseLimits({ LH_BUILD_COMMIT_LIMIT: "90", LH_BUILD_START_MAX: "60" }), { abort: 90, startMax: 60 });
		assert.equal(parseLimits({ LH_BUILD_COMMIT_LIMIT: "99" }).abort, 95);
		assert.deepEqual(parseLimits({ LH_BUILD_COMMIT_LIMIT: "x", LH_BUILD_START_MAX: "" }), { abort: 77, startMax: 70 });
		assert.equal(parseLimits({ LH_BUILD_COMMIT_LIMIT: "50" }).startMax, 50);
	});
});

describe("parseLimits in GB", () => {
	it("converts absolute GB against the commit limit and wins over percent", () => {
		const l = parseLimits({ LH_BUILD_COMMIT_LIMIT_GB: "27", LH_BUILD_COMMIT_LIMIT: "50" }, 34.9);
		assert.ok(Math.abs(l.abort - 77.36) < 0.01);
		assert.equal(l.startMax, 70);
		assert.equal(parseLimits({ LH_BUILD_START_MAX_GB: "20" }, 40).startMax, 50);
	});
	it("ignores GB when the total is unknown", () => assert.equal(parseLimits({ LH_BUILD_COMMIT_LIMIT_GB: "27" }).abort, 77));
});

describe("parseServers", () => {
	it("needs a scratch dir", () => assert.throws(() => parseServers({})));
	it("defaults to 3000 and 3001 with the walk data dir", () => {
		const s = parseServers({ LH_SWAP_SCRATCH: "C:\\s" });
		assert.deepEqual(s, [
			{ port: 3000, env: {}, log: "C:\\s\\server3000.log" },
			{ port: 3001, env: { LH_DATA_DIR: "C:\\s\\walk-data" }, log: "C:\\s\\server3001.log" },
		]);
	});
	it("parses an explicit spec and rejects bad ports", () => {
		assert.deepEqual(parseServers({ LH_SWAP_SCRATCH: "S", LH_SWAP_SERVERS: "4000:A=1,B=x=y" })[0].env, { A: "1", B: "x=y" });
		assert.throws(() => parseServers({ LH_SWAP_SCRATCH: "S", LH_SWAP_SERVERS: "abc" }));
	});
});

function fake(opts: { renameFail?: string; healthy?: (port: number) => boolean; files?: string[] } = {}) {
	const log: string[] = [];
	const files = new Set(opts.files ?? [".next", ".next-staging", ".next-staging/BUILD_ID", ".next-old"]);
	const fs = {
		exists: (p: string) => files.has(p),
		rmrf: (p: string) => { log.push(`rm ${p}`); files.delete(p); },
		rename: async (a: string, b: string) => {
			if (opts.renameFail === `${a}>${b}`) throw new Error("EBUSY");
			log.push(`mv ${a} ${b}`); files.delete(a); files.add(b);
		},
	};
	const proc = {
		stopServer: async (s: { port: number }) => { log.push(`stop ${s.port}`); },
		startServer: (s: { port: number }) => { log.push(`start ${s.port}`); },
		healthy: async (s: { port: number }) => { log.push(`health ${s.port}`); return opts.healthy ? opts.healthy(s.port) : true; },
		warm: async (s: { port: number }) => { log.push(`warm ${s.port}`); },
	};
	return { fs, proc, log, files };
}
const servers = [{ port: 3000, env: {}, log: "a" }, { port: 3001, env: {}, log: "b" }];
const base = { servers, dist: ".next", staging: ".next-staging", old: ".next-old" };

describe("runSwap", () => {
	it("stops both, swaps, starts both, checks health, then deletes the old build", async () => {
		const f = fake();
		const r = await runSwap({ ...base, fs: f.fs, proc: f.proc });
		assert.equal(r.code, EXIT.OK);
		assert.deepEqual(f.log, ["rm .next-old", "stop 3000", "stop 3001", "mv .next .next-old", "mv .next-staging .next", "start 3000", "start 3001", "health 3000", "health 3001", "warm 3000", "warm 3001", "rm .next-old"]);
	});
	it("refuses (touching nothing) when staging has no BUILD_ID", async () => {
		const f = fake({ files: [".next", ".next-staging"] });
		const r = await runSwap({ ...base, fs: f.fs, proc: f.proc });
		assert.equal(r.code, EXIT.BUILD_FAILED);
		assert.deepEqual(f.log, []);
	});
	it("a failed second rename restores the old .next and restarts the servers", async () => {
		const f = fake({ renameFail: ".next-staging>.next" });
		const r = await runSwap({ ...base, fs: f.fs, proc: f.proc });
		assert.equal(r.code, EXIT.SWAP_FAILED_ROLLED_BACK);
		assert.deepEqual(f.log.slice(-5), ["mv .next-old .next", "start 3000", "start 3001", "warm 3000", "warm 3001"]);
		assert.ok(f.files.has(".next") && f.files.has(".next-staging"));
	});
	it("a failed first rename leaves .next in place and restarts the servers", async () => {
		const f = fake({ renameFail: ".next>.next-old" });
		const r = await runSwap({ ...base, fs: f.fs, proc: f.proc });
		assert.equal(r.code, EXIT.SWAP_FAILED_ROLLED_BACK);
		assert.deepEqual(f.log.slice(-4), ["start 3000", "start 3001", "warm 3000", "warm 3001"]);
		assert.ok(!f.log.includes("mv .next-old .next"));
	});
	it("an unhealthy new build is rolled back to the old one", async () => {
		const f = fake({ healthy: (p) => p !== 3001 });
		const r = await runSwap({ ...base, fs: f.fs, proc: f.proc });
		assert.equal(r.code, EXIT.HEALTH_FAILED_ROLLED_BACK);
		assert.deepEqual(f.log.slice(9), ["stop 3000", "stop 3001", "mv .next .next-staging", "mv .next-old .next", "start 3000", "start 3001", "warm 3000", "warm 3001", "rm .next-staging"]);
		assert.ok(f.files.has(".next") && !f.files.has(".next-old") && !f.files.has(".next-staging"));
	});
	it("with no existing .next it just moves staging in", async () => {
		const f = fake({ files: [".next-staging", ".next-staging/BUILD_ID"] });
		const r = await runSwap({ ...base, fs: f.fs, proc: f.proc });
		assert.equal(r.code, EXIT.OK);
		assert.ok(!f.log.includes("mv .next .next-old"));
	});
});

/** Fake fetch: `answer(path)` returns {status, body} or throws; every call is recorded with its method and signal. */
function fakeFetch(answer: (path: string) => { status: number; body: string } | Error | "hang" = () => ({ status: 200, body: "ok" })) {
	const calls: { path: string; method: string; signal: AbortSignal | undefined }[] = [];
	const fetchFn = (url: string, init: { method: string; signal?: AbortSignal }) => {
		const path = url.replace("http://127.0.0.1:3000", "");
		calls.push({ path, method: init.method, signal: init.signal });
		const a = answer(path);
		if (a === "hang") return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
		if (a instanceof Error) return Promise.reject(a);
		return Promise.resolve(new Response(a.body, { status: a.status }));
	};
	return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}
const foldersBody = JSON.stringify({ folders: [{ slug: "bio" }, { slug: "chem" }] });

describe("warmUp", () => {
	it("GETs every warm route once, in order, then the first folder, logging a timed line per URL", async () => {
		const f = fakeFetch((p) => ({ status: 200, body: p === "/api/folders" ? foldersBody : "ok" }));
		const lines: string[] = [];
		await warmUp({ port: 3000, fetchFn: f.fetchFn, log: (m: string) => { lines.push(m); } });
		const expected = [...WARM_PATHS, "/folder/bio"];
		assert.deepEqual(f.calls.map((c) => c.path), expected);
		assert.ok(f.calls.every((c) => c.method === "GET" && c.signal instanceof AbortSignal));
		assert.equal(lines.length, expected.length);
		assert.match(lines[0]!, /^warm 3000 \/today -> 200 in \d+ ms$/);
		assert.match(lines[lines.length - 1]!, /^warm 3000 \/folder\/bio -> 200 in \d+ ms$/);
	});
	it("lists the routes the swap must warm", () => {
		for (const p of ["/today", "/concepts", "/search", "/review", "/profile", "/api/next", "/api/studyflow", "/api/concepts?today=1", "/api/concepts/map", "/api/today/briefing"]) assert.ok(WARM_PATHS.includes(p), p);
	});
	it("ignores failures (refused, non-200) and keeps going", async () => {
		const f = fakeFetch((p) => (p === "/concepts" ? new TypeError("fetch failed") : p === "/search" ? { status: 500, body: "" } : { status: 200, body: p === "/api/folders" ? foldersBody : "" }));
		const lines: string[] = [];
		await assert.doesNotReject(warmUp({ port: 3000, fetchFn: f.fetchFn, log: (m: string) => { lines.push(m); } }));
		assert.equal(f.calls.length, WARM_PATHS.length + 1);
		assert.ok(lines.some((l) => l.includes("/concepts -> failed (TypeError)")));
		assert.ok(lines.some((l) => l.includes("/search -> 500")));
	});
	it("gives each GET its own timeout and logs it as failed", async () => {
		const f = fakeFetch((p) => (p === "/today" ? "hang" : { status: 200, body: "" }));
		const lines: string[] = [];
		await warmUp({ port: 3000, fetchFn: f.fetchFn, timeoutMs: 20, log: (m: string) => { lines.push(m); } });
		assert.match(lines[0]!, /^warm 3000 \/today -> failed \(TimeoutError\) in \d+ ms$/);
		assert.equal(f.calls.length, WARM_PATHS.length);
	});
	it("skips the folder page when /api/folders lists none, or is not JSON", async () => {
		const none = fakeFetch((p) => ({ status: 200, body: p === "/api/folders" ? JSON.stringify({ folders: [] }) : "" }));
		const l1: string[] = [];
		await warmUp({ port: 3000, fetchFn: none.fetchFn, log: (m: string) => { l1.push(m); } });
		assert.equal(none.calls.length, WARM_PATHS.length);
		assert.ok(l1[l1.length - 1]!.includes("skipped"));
		const junk = fakeFetch((p) => ({ status: 200, body: p === "/api/folders" ? "<html>" : "" }));
		await warmUp({ port: 3000, fetchFn: junk.fetchFn, log: () => {} });
		assert.equal(junk.calls.length, WARM_PATHS.length);
	});
});

describe("firstFolderSlug", () => {
	it("reads the first slug, null otherwise", () => {
		assert.equal(firstFolderSlug(foldersBody), "bio");
		assert.equal(firstFolderSlug('{"folders":[]}'), null);
		assert.equal(firstFolderSlug("nope"), null);
		assert.equal(firstFolderSlug('{"folders":[{"slug":""}]}'), null);
	});
});

describe("liveBuildClash (--from must not be the live build)", () => {
	it("returns the id when the --from build is the live build, ignoring trailing newlines", () => {
		assert.equal(liveBuildClash("abc123\n", "abc123"), "abc123");
		assert.equal(liveBuildClash("abc123", "abc123\r\n"), "abc123");
	});
	it("does not clash for a different build", () => assert.equal(liveBuildClash("new456\n", "abc123\n"), null));
	it("does not clash when there is no live build or the ids are blank", () => {
		assert.equal(liveBuildClash("abc123", null), null);
		assert.equal(liveBuildClash("abc123", undefined), null);
		assert.equal(liveBuildClash("  \n", "  \n"), null);
	});
});

describe("serverStartCommand", () => {
	it("uses Start-Process hidden with the log redirect and escapes single quotes", () => {
		const { file, args } = serverStartCommand({ port: 3007, log: "C:/o'k/s.log" });
		assert.equal(file, "powershell");
		assert.equal(args[args.length - 1], `Start-Process cmd.exe -ArgumentList '/c npx next start -p 3007 -H 127.0.0.1 > "C:/o''k/s.log" 2>&1' -WindowStyle Hidden`);
	});
});

describe("junction safety (Windows)", { skip: process.platform !== "win32" }, () => {
	const setup = () => {
		const base = mkdtempSync(join(tmpdir(), "lh-junction-"));
		mkdirSync(join(base, "target", "sub"), { recursive: true });
		writeFileSync(join(base, "target", "sub", "keep.txt"), "x");
		mkdirSync(join(base, "tree", "node_modules"), { recursive: true });
		writeFileSync(join(base, "tree", "BUILD_ID"), "1");
		symlinkSync(join(base, "target"), join(base, "tree", "node_modules", "pkg"), "junction");
		return base;
	};
	it("removeTree unlinks a junction and leaves its target intact", () => {
		const base = setup();
		try {
			removeTree(join(base, "tree"));
			assert.equal(existsSync(join(base, "tree")), false);
			assert.equal(existsSync(join(base, "target", "sub", "keep.txt")), true);
		} finally { rmSync(base, { recursive: true, force: true }); }
	});
	it("copyTree recreates the junction (no duplicate of the target), and removing the copy keeps the target", () => {
		const base = setup();
		try {
			copyTree(join(base, "tree"), join(base, "copy"));
			assert.equal(lstatSync(join(base, "copy", "node_modules", "pkg")).isSymbolicLink(), true);
			assert.equal(existsSync(join(base, "copy", "BUILD_ID")), true);
			removeTree(join(base, "copy"));
			assert.equal(existsSync(join(base, "target", "sub", "keep.txt")), true);
		} finally { rmSync(join(base, "tree", "node_modules", "pkg"), { force: true, recursive: false }); rmSync(base, { recursive: true, force: true }); }
	});
});
