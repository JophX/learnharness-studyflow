/** The memory family: notes the agents read and write, settings they change in chat, the Profile page's data. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-memory-"));
process.env.LH_DATA_DIR = DATA;
const { memoryTools } = await import("../src/agent/tools/memory.ts");
const { createTeacherTools, createProberTools } = await import("../src/agent/tools.ts");
const { practiceTools } = await import("../src/agent/tools/practice.ts");
const { companionTools } = await import("../src/agent/tools/companion.ts");
const { composeInstructions, fillToolPlaceholders } = await import("../src/agent/teacher-agent.ts");
const { sessionContextFor } = await import("../src/server/context-pack.ts");
const { companionContextFor } = await import("../src/server/companion.ts");
const { getProfile } = await import("../src/store/learner.ts");
const { memoryNotes, readPreferences, changeSetting } = await import("../src/store/learner-memory.ts");
const { readSettings } = await import("../src/store/settings.ts");
const profileRoute = await import("../app/api/profile/route.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const tools = memoryTools();
const text = (r: unknown) => (r as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
const call = (name: "memory" | "change_setting", args: object) => tools[name]!.execute("t", args as never);
const NOW = new Date("2026-11-06T12:00:00");

describe("the memory tool", () => {
	it("remembers a note, edits it and forgets it, in the profile file the student can read", async () => {
		const seeded = memoryNotes().length;
		assert.match(text(await call("memory", { action: "remember", note: "Prefers short answers." })), /Remembered/);
		assert.equal(memoryNotes().length, seeded + 1);
		assert.match(getProfile(), /^- Prefers short answers\.$/m);
		assert.match(text(await call("memory", { action: "update", match: "short answers", note: "Prefers short answers with a code example." })), /Changed/);
		assert.ok(memoryNotes().includes("Prefers short answers with a code example."));
		assert.match(text(await call("memory", { action: "forget", match: "code example" })), /Forgot/);
		assert.equal(memoryNotes().length, seeded);
	});
	it("does not duplicate a note and refuses an ambiguous or unknown one with the reason", async () => {
		await call("memory", { action: "remember", note: "Has an exam in Algorithms." });
		assert.match(text(await call("memory", { action: "remember", note: "has an exam in algorithms" })), /Already/);
		await assert.rejects(call("memory", { action: "forget", match: "zebra" }), /No note matches/);
		await call("memory", { action: "remember", note: "Has an exam in Networks." });
		await assert.rejects(call("memory", { action: "forget", match: "exam" }), /More than one/);
	});
	it("a full memory says what to do", async () => {
		await assert.rejects(async () => {
			for (let i = 0; i < 20; i++) await call("memory", { action: "remember", note: `Filler note number ${i} ${"word ".repeat(40)}` });
		}, /full/);
	});
});

describe("the memory is read into context", () => {
	it("a lesson context carries the notes and the settings the student asked for", async () => {
		fs.writeFileSync(path.join(DATA, "learner", "profile.md"), "- Likes code examples.\n- Mother tongue is Swedish.\n");
		await call("change_setting", { setting: "quiz_frequency", value: "none" });
		const ctx = await sessionContextFor({ title: "Quick question", messages: [] } as never, "c1", [], NOW);
		assert.match(ctx!, /Likes code examples\./);
		assert.match(ctx!, /no quizzes/i);
	});
	it("the companion's context carries them too", async () => {
		const ctx = await companionContextFor(NOW, { range: async () => ({ blocks: [], stale: false, connected: false }), work: () => [] });
		assert.match(ctx, /Likes code examples\./);
		assert.match(ctx, /no quizzes/i);
	});
});

describe("settings by chat", () => {
	it("a teaching preference is stored, can last only today, and resets", async () => {
		assert.match(text(await call("change_setting", { setting: "lesson_length", value: "short" })), /Short lessons/);
		assert.equal(readPreferences(NOW).lesson_length?.value, "short");
		await call("change_setting", { setting: "tone", value: "direct", today: true });
		assert.equal(readPreferences(NOW).tone?.value, "direct");
		assert.equal(readPreferences(new Date(Date.now() + 36 * 3600_000)).tone, undefined, "gone tomorrow (the tool stamps the real today, so tomorrow is relative to the real clock)");
		await call("change_setting", { setting: "lesson_length", value: "default" });
		assert.equal(readPreferences(NOW).lesson_length, undefined);
		await assert.rejects(call("change_setting", { setting: "tone", value: "sarcastic" }), /Tone is one of/);
	});
	it("language, theme, text size and voice input go to the real settings or the language preference", async () => {
		await call("change_setting", { setting: "language", value: "swedish" });
		assert.equal(readPreferences(NOW).language?.value, "Swedish");
		await call("change_setting", { setting: "theme", value: "light" });
		await call("change_setting", { setting: "text_size", value: "large" });
		const r = changeSetting("voice_input_language", "Swedish");
		assert.equal(r.ok, true);
		const s = readSettings()!;
		assert.equal(s.appearance?.mode, "light");
		assert.equal(s.appearance?.proseFontSize, 18);
		assert.equal(s.dictation?.language, "sv");
	});
	it("a date is not a setting", () => {
		const r = changeSetting("exam_date", "2026-11-20");
		assert.equal(r.ok, false);
	});
});

describe("every student-facing agent has the tools and the guidance", () => {
	const names = (t: Record<string, unknown>) => Object.keys(t).map((name) => ({ name }));
	const sets = {
		teacher: createTeacherTools({ chatId: "x", chatStore: { getChat: () => undefined, listChats: () => [] } } as never),
		prober: createProberTools({ chatId: "x", chatStore: { getChat: () => undefined, listChats: () => [] } } as never),
		practice: practiceTools({ chatId: "x", chatStore: { getChat: () => undefined, listChats: () => [] } } as never),
		companion: companionTools({} as never),
	};
	for (const [kind, set] of Object.entries(sets)) {
		it(`${kind} can remember, forget and change settings`, () => {
			assert.ok("memory" in set && "change_setting" in set);
		});
	}
	for (const kind of ["teacher", "prober", "practice"] as const) {
		it(`the ${kind} prompt tells when to remember, forget and change settings`, () => {
			const p = fillToolPlaceholders(composeInstructions(kind), names(sets[kind]));
			assert.match(p, /`memory` \(action remember\)/);
			assert.match(p, /action forget/);
			assert.match(p, /`change_setting`/);
			assert.match(p, /StudyFlow/);
		});
	}
	it("the companion prompt names both tools and sends dates to StudyFlow", () => {
		const p = composeInstructions("companion");
		assert.match(p, /`memory`/);
		assert.match(p, /`change_setting`/);
		assert.match(p, /remember that/);
	});
	it("a prompt without the tool carries no memory guidance", () => {
		assert.doesNotMatch(fillToolPlaceholders(composeInstructions("teacher"), [{ name: "quiz" }]), /change_setting/);
	});
});

describe("the Profile page's data", () => {
	it("lists notes and the settings in plain words, and edits and deletes through the page's route", async () => {
		await call("change_setting", { setting: "quiz_frequency", value: "rare" });
		const get = await (await profileRoute.GET()).json();
		assert.ok(get.notes.includes("Likes code examples."));
		assert.ok(get.preferences.some((p: { text: string }) => p.text === "Few quizzes"));
		const put = (body: object) => profileRoute.PUT(new Request("http://x/api/profile", { method: "PUT", body: JSON.stringify(body) }));
		const edited = await (await put({ notes: ["Likes worked examples.", "Mother tongue is Swedish."] })).json();
		assert.deepEqual(edited.notes, ["Likes worked examples.", "Mother tongue is Swedish."]);
		const cleared = await (await put({ clearPreference: "quiz_frequency" })).json();
		assert.ok(!cleared.preferences.some((p: { key: string }) => p.key === "quiz_frequency"));
		assert.deepEqual((await (await put({ notes: [] })).json()).notes, []);
		assert.deepEqual(memoryNotes(), []);
	});
	it("the page shows the notes as a list the student can edit and forget, not as one text box", () => {
		const src = fs.readFileSync(path.join(import.meta.dirname, "..", "app", "profile", "page.tsx"), "utf8");
		assert.match(src, /data-testid="profile-note"/);
		assert.match(src, /Forget/);
		assert.match(src, /Edit/);
		assert.doesNotMatch(src, /profile-text/);
	});
});
