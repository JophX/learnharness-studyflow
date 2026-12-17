#!/usr/bin/env node
/**
 * B07: runs a payload of the study app through StudyFlow's own validation, as a dry run, in StudyFlow's probe world.
 *
 *   node scripts/sf-contract-check.mjs <payload.json>
 *
 * The file is either a bare harness_sync payload ({course, syncId, ...}) or
 *   { fixture?, now?, setup?: {courseId, requirements:[...]}, harness_sync?: {...}, passport_apply_patch?: {courseId, patch, ...} }
 * where setup creates the passport items the payload's refs point at (passport_create) before the dry runs.
 * StudyFlow is found through STUDYFLOW_DIR (default: the AppsScript_Project folder on the Desktop).
 * Prints {ok, results:[{action, ok, status, message, changes, problems}]}; exit 0 when every call answered a preview
 * with no "not found" and changed nothing, 1 when one did not, 2 when StudyFlow is not on this disk.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";

const ROOT = process.env.STUDYFLOW_DIR || path.join(os.homedir(), "OneDrive", "Desktop", "AppsScript_Project");
const WORLD = path.join(ROOT, "scratch", "overhaul");
const file = process.argv[2];
if (!file) { console.error("usage: sf-contract-check.mjs <payload.json>"); process.exit(1); }
if (!fs.existsSync(path.join(WORLD, "_student_world.js"))) { console.log(JSON.stringify({ ok: false, skipped: true, message: `StudyFlow is not at ${ROOT}` })); process.exit(2); }

const doc = JSON.parse(fs.readFileSync(file, "utf8"));
const calls = doc.harness_sync || doc.passport_apply_patch || doc.setup ? doc : { harness_sync: doc };

const require = createRequire(path.join(WORLD, "x.js"));
const now = doc.now ? new Date(doc.now) : new Date(2026, 9, 10, 17, 0);
/* "fixture" names one of StudyFlow's student snapshots (its real passports); without it the world is empty but for the course. */
let w;
if (doc.fixture) w = require(path.join(WORLD, "_student_world.js")).buildStudentWorld({ fixture: doc.fixture, now }).w;
else {
	w = require(path.join(WORLD, "_kit.js")).makeWorld({ now });
	w.addFeed((calls.harness_sync || {}).course || (calls.setup || {}).courseId || "COURSE");
}
const call = (action, params) => { try { return w.call("apiCall", action, params) || {}; } catch (e) { return { status: "error", message: String(e.message || e) }; } };

const results = [];
const record = (action, reply, extra = []) => {
	const text = JSON.stringify(reply.changes || []);
	const problems = [...extra];
	if (reply.status !== "preview") problems.push(`answered "${reply.status}"${reply.message ? `: ${reply.message}` : ""}, not a preview`);
	if (/not found/.test(text)) problems.push(`a ref is not in the passport: ${(reply.changes || []).filter((c) => /not found/.test(c)).join("; ")}`);
	results.push({ action, ok: problems.length === 0, status: reply.status, message: reply.message ?? null, changes: reply.changes || [], problems });
};

if (calls.setup) {
	const s = call("passport_create", calls.setup);
	if (s.status !== "success") { results.push({ action: "setup", ok: false, status: s.status, message: s.message ?? null, changes: [], problems: ["the passport items for the refs could not be made: " + (s.message ?? s.status)] }); }
}
const dump = () => JSON.stringify(call("get_passports", { courseId: (calls.harness_sync || {}).course || (calls.passport_apply_patch || {}).courseId }));
const before = dump();
if (calls.harness_sync) {
	const { apply, ...rest } = calls.harness_sync;
	record("harness_sync", call("harness_sync", { ...rest, apply: false }));
}
if (calls.passport_apply_patch) record("passport_apply_patch", call("passport_apply_patch", { ...calls.passport_apply_patch, dryRun: true }));
if (dump() !== before) results.push({ action: "dry run", ok: false, changes: [], problems: ["a dry run changed the passport"] });

const ok = results.length > 0 && results.every((r) => r.ok);
console.log(JSON.stringify({ ok, results }, null, 1));
process.exit(ok ? 0 : 1);
