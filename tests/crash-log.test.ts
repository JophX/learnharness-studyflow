import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { errorLogPath, logServerError, MAX_LOG_BYTES } from "../src/server/crash-log.ts";
import { createWatchdog } from "../src/server/course-setup/watch.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lh-crashlog-"));

test("an entry has a timestamp, the kind and the stack", () => {
	const d = tmp();
	logServerError(d, "unhandledRejection", new Error("boom"), new Date("2026-11-07T19:33:00Z"));
	const text = fs.readFileSync(errorLogPath(d), "utf8");
	assert.match(text, /^\[2026-11-07T19:33:00.000Z\] unhandledRejection/);
	assert.match(text, /Error: boom\n\s+at /);
	fs.rmSync(d, { recursive: true, force: true });
});

test("the log rotates at 1 MB and a non-error reason is written", () => {
	const d = tmp();
	const file = errorLogPath(d);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, "x".repeat(MAX_LOG_BYTES));
	logServerError(d, "uncaughtException", "plain string");
	assert.equal(fs.statSync(`${file}.1`).size, MAX_LOG_BYTES);
	assert.match(fs.readFileSync(file, "utf8"), /plain string/);
	fs.rmSync(d, { recursive: true, force: true });
});

test("logging never throws, even where the folder cannot be made", () => {
	const d = tmp();
	const blocker = path.join(d, "file");
	fs.writeFileSync(blocker, "");
	assert.doesNotThrow(() => logServerError(path.join(blocker, "sub"), "x", new Error("y")));
	fs.rmSync(d, { recursive: true, force: true });
});

test("a watchdog callback that throws does not escape the timer", async () => {
	const orig = console.error;
	console.error = () => {};
	try {
		createWatchdog(5, () => { throw new Error("late"); });
		await new Promise((r) => setTimeout(r, 30)); // an escaped throw would fail the run as uncaughtException
	} finally { console.error = orig; }
});
