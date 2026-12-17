/** E03: the always-present profile: seeded from the learner's own words, editable, capped at 300 tokens, composed into the session context. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { checkProfile, PROFILE_MAX_TOKENS, SEED_PROFILE } from "../src/core/profile.ts";
import { estimateTokens } from "../src/core/context-pack.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-profile-"));
process.env.LH_DATA_DIR = DATA;
const { getProfile, saveProfile } = await import("../src/store/learner.ts");
const { sessionContextFor } = await import("../src/server/context-pack.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe("the profile", () => {
	it("the seed fits the limit and holds the learner's own words", () => {
		assert.ok(estimateTokens(SEED_PROFILE) <= PROFILE_MAX_TOKENS);
		assert.match(SEED_PROFILE, /Swedish/);
		assert.match(SEED_PROFILE, /reinforcement learning/);
		assert.match(SEED_PROFILE, /highest grade/);
	});
	it("is seeded on first read, then the learner's edit replaces it", () => {
		assert.equal(getProfile(), SEED_PROFILE);
		assert.equal(saveProfile("- Likes demos.").ok, true);
		assert.equal(getProfile(), "- Likes demos.");
	});
	it("refuses an over-long or empty profile with the reason and keeps the old one", () => {
		const r = saveProfile("word ".repeat(800));
		assert.equal(r.ok, false);
		assert.match((r as { reason: string }).reason, /limit is about 450/);
		assert.equal(checkProfile("  ").ok, false);
		assert.equal(getProfile(), "- Likes demos.");
	});
	it("is composed into every session context, first", async () => {
		const rec = { title: "Quick question", messages: [] } as never;
		const ctx = await sessionContextFor(rec, "c1", [], new Date("2026-11-05T12:00:00Z"));
		assert.ok(ctx?.startsWith("# Who the learner is"));
		assert.match(ctx!, /- Likes demos\./);
	});
});
