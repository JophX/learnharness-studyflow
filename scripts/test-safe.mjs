// Runs the test suite without touching your real data and without popping up windows.
// Every test gets a throwaway data folder.
//   node scripts/test-safe.mjs [test files...]
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const files = process.argv.slice(2);
const tests = files.length ? files : readdirSync(path.join(root, "tests"))
	.filter((f) => /\.test\.tsx?$/.test(f))
	.map((f) => path.join("tests", f));
const data = mkdtempSync(path.join(tmpdir(), "lh-test-data-"));
const started = Date.now();
const run = spawnSync(process.execPath, [
	path.join(root, "node_modules", "tsx", "dist", "cli.mjs"),
	"--test", "--test-timeout=120000", ...tests,
], { cwd: root, windowsHide: true, stdio: "inherit", env: { ...process.env, NODE_ENV: "test", LH_DATA_DIR: data } });
rmSync(data, { recursive: true, force: true });
console.log(`measured duration: ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(run.status ?? 1);
