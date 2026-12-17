/**
 * The BIRTH STAMP (per-session models, owner ruling 2026-09-28): every
 * session owns its model + thinking level from birth — POST /api/chats
 * stamps the newborn chat verbatim from the settings record's STRONG
 * slot, the new-session default. From then on the strong slot never
 * reaches the session again (in-session picks write the session's own
 * record; resolveConversationSpec prefers chat.settings.model).
 *
 * This pin drives the actual route handler (framework-free
 * Request/Response) under an isolated LH_DATA_DIR — the seam must be set
 * before the first import that transitively loads config.ts, so every
 * app-module import is dynamic (the prompt-overrides discipline).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-birth-stamp-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { POST } = await import("../app/api/chats/route.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function post(extra: Record<string, unknown> = {}): Promise<Response> {
	return POST(new Request("http://test/api/chats", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title: "teach me the chain rule", ...extra }),
	}));
}

describe("POST /api/chats — the birth stamp", () => {
	it("stamps the newborn verbatim from the strong slot (model + thinking level)", async () => {
		writeSettings({
			version: 1,
			models: {
				strong: {
					model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
					thinkingLevel: "low",
				},
			},
		});
		const res = await post();
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.deepEqual(record.settings, {
			model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
			thinkingLevel: "low",
		});
	});

	it("no strong slot configured (fresh BYOK boot) → NO stamp; the turn gate refuses downstream", async () => {
		fs.rmSync(path.join(TMP_DATA, "settings.json"), { force: true });
		assert.equal(readSettings(), null);
		const res = await post();
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.equal(record.settings, undefined, "nothing stamped — nothing to lie about");
	});

	it("an unset thinking level rides as-is — the session's level resolves (strong's, then the model's ladder)", async () => {
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } } },
		});
		const res = await post();
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.equal(record.settings?.thinkingLevel, undefined);
		assert.deepEqual(record.settings, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	});

	it("changing the strong slot afterward NEVER touches existing sessions — the stamp is a copy, not a live view", async () => {
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } },
		});
		const first = (await (await post()).json()) as { id: string };
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openai", id: "gpt-6-luna" }, thinkingLevel: "low" } },
		});
		const second = (await (await post()).json()) as { id: string };
		// The pre-change session keeps its stamp; the post-change session
		// carries the new default. This is the regression pin for the
		// reported bug (2026-09-28): both UIs showed the strong slot while
		// every chat ran a fossil stamp.
		const firstRecord = chatStore.getChat(first.id);
		const secondRecord = chatStore.getChat(second.id);
		assert.ok(firstRecord && secondRecord);
		assert.equal(firstRecord.settings?.model?.id, "z-ai/glm-5.3-flash");
		assert.equal(secondRecord.settings?.model?.id, "gpt-6-luna");
	});
});

describe("POST /api/chats - model roles (M07)", () => {
	const cliRecord = (agent?: object) => ({ version: 1 as const, models: { strong: { model: { provider: "claude-code", id: "sonnet" }, thinkingLevel: "low" as const } }, ...(agent ? { agent } : {}) });
	it("a planner session is stamped opus/max", async () => {
		writeSettings(cliRecord());
		const { id } = (await (await post({ planner: true })).json()) as { id: string };
		assert.deepEqual(chatStore.getChat(id)!.settings, { model: { provider: "claude-code", id: "opus" }, thinkingLevel: "max" });
	});
	it("an ordinary session keeps the teacher role (sonnet/medium)", async () => {
		writeSettings(cliRecord());
		const { id } = (await (await post()).json()) as { id: string };
		assert.deepEqual(chatStore.getChat(id)!.settings, { model: { provider: "claude-code", id: "sonnet" }, thinkingLevel: "medium" });
	});
	it("a quick question session uses the ask role", async () => {
		writeSettings(cliRecord({ sessionRoles: { ask: { thinkingLevel: "low" } } }));
		const { id } = (await (await post({ purpose: "ask" })).json()) as { id: string };
		assert.equal(chatStore.getChat(id)!.settings?.thinkingLevel, "low");
	});
	it("a changed role in settings is used by the next session", async () => {
		writeSettings(cliRecord({ sessionRoles: { planner: { thinkingLevel: "xhigh" } } }));
		const { id } = (await (await post({ planner: true })).json()) as { id: string };
		assert.equal(chatStore.getChat(id)!.settings?.thinkingLevel, "xhigh");
	});
});

// Guard (7 Nov): "Teach me this" showed its generated paragraph as the learner's own words. A button-started session is
// marked, so the view shows the short title instead; a typed question is not.
describe("POST /api/chats — a button-started session is marked as an opening", () => {
	it("marks a session whose first message a button wrote (title differs from its short label), not a typed one", async () => {
		const button = (await (await post({ title: "Teach me \"cache\" from my own course material…", displayTitle: "Concept: cache" })).json()) as { id: string };
		assert.equal(chatStore.getChat(button.id)?.opening, true);
		const typed = (await (await post()).json()) as { id: string };
		assert.equal(chatStore.getChat(typed.id)?.opening, undefined);
	});
});
