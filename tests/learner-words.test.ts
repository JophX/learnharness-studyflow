import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

/**
 * Guard (B4/X4): the student sees plain words, never the system's own
 * vocabulary. Scans the text a component can put on screen (string literals
 * and JSX text with a space in them, comments removed) for internal words.
 * Files owned by other in-flight work are listed in PENDING and must shrink.
 */
const BANNED = [
	/\bprobe\b/i, /\bprobing\b/i, /\bblueprint\b/i, /\bskill map\b/i, /\buntagged\b/i,
	/\bcompact(ing)? (context|session)\b/i, /\bstatuses derive\b/i, /\bwaiting for input\b/i,
	/\bm\d{1,2}\b/, /\bsonnet\b/i, /\bopus\b/i, /\bhaiku\b/i, /\bshow the request\b/i, /\bstarted from\b/i, /\bbackground agents?\b/i,
];
// Files not yet reworded go here; the set is empty now.
const PENDING = new Set<string>([]);

function files(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = join(dir, e.name);
		if (e.isDirectory()) return PENDING.has(e.name) || e.name === "ui" ? [] : files(p);
		return e.name.endsWith(".tsx") && !PENDING.has(e.name) ? [p] : [];
	});
}

function visibleStrings(src: string): string[] {
	const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
	const out: string[] = [];
	for (const m of code.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`|>([^<>{}\n]+)</g)) {
		const s = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").trim();
		if (/\s/.test(s) && /[A-Za-z]{3}/.test(s)) out.push(s);
	}
	return out;
}

describe("learner words", () => {
	it("no internal vocabulary in student-facing component text", () => {
		const hits: string[] = [];
		for (const f of files("components")) {
			for (const s of visibleStrings(readFileSync(f, "utf8"))) {
				if (BANNED.some((re) => re.test(s))) hits.push(`${f}: ${s.slice(0, 100)}`);
			}
		}
		assert.deepEqual(hits, []);
	});

	it("an opening request is never rendered", () => {
		const chat = readFileSync("components/chat.tsx", "utf8");
		assert.doesNotMatch(chat, /opening-message|Show the request/);
	});

	it("the teacher voice forbids speaking of 'the app' in the third person", () => {
		const voice = readFileSync("src/agent/prompts/shared/10-voice.md", "utf8");
		assert.match(voice, /Never refer to "the app"/);
	});

	it("the prompts' example speech to the learner uses plain words, not the system's labels", () => {
		const hits: string[] = [];
		const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".md") ? [join(dir, e.name)] : []);
		for (const f of walk("src/agent/prompts")) {
			for (const m of readFileSync(f, "utf8").matchAll(/"([^"\n]{12,})"/g)) {
				if (/\b(twin|retest|surrendered|concluded|metadata|my framing)\b/i.test(m[1]!) && !/Never|never|\bnot\b/.test(m[1]!)) hits.push(`${f}: ${m[1]!.slice(0, 80)}`);
			}
		}
		assert.deepEqual(hits, []);
	});

	it("the setup's probe-stage text speaks to the learner in the second person", () => {
		const setup = readFileSync("components/course-setup.tsx", "utf8");
		assert.doesNotMatch(setup, /does not know what you|studying this with the app/);
		assert.match(setup, /I don't know yet what you already know/);
	});
});
