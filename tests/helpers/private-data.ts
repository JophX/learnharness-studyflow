// Import FIRST in a test file that adds documents: it gets its own throwaway data folder, so it cannot disturb
// test files running at the same time against the shared LH_DATA_DIR (document counts, concept caches).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after } from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-private-data-"));
process.env.LH_DATA_DIR = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true }));
