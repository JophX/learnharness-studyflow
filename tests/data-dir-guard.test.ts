import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { ROOT } from "../config";

// A test process must never resolve its data folder to <repo>/data, even with LH_DATA_DIR unset.
test("a node-test process without LH_DATA_DIR gets a temp data folder, never <repo>/data", () => {
	const probe = 'import("./config.ts").then(m=>{console.log(JSON.stringify([m.PATHS.data,process.env.LH_DATA_DIR]))})';
	const cases: Partial<NodeJS.ProcessEnv>[] =[{ NODE_TEST_CONTEXT: "child-v8" }, { NODE_ENV: "test" }];
	for (const env of cases) {
		const e: NodeJS.ProcessEnv = { ...process.env, ...env };
		delete e.LH_DATA_DIR;
		if (!("NODE_TEST_CONTEXT" in env)) delete e.NODE_TEST_CONTEXT;
		const r = spawnSync(process.execPath, [path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), "-e", probe], { cwd: ROOT, env: e, encoding: "utf8" });
		assert.equal(r.status, 0, r.stderr);
		const [dataDir, inherited] = JSON.parse(r.stdout.trim().split("\n").pop()!);
		assert.notEqual(path.resolve(dataDir), path.join(ROOT, "data"));
		assert.equal(dataDir, inherited, "exported for child processes");
	}
});

test("this very test process is outside <repo>/data", async () => {
	const { PATHS } = await import("../config");
	assert.ok(!path.resolve(PATHS.data).startsWith(path.join(ROOT, "data")));
});
