/**
 * M07: models by role. Opus max plans, Sonnet medium teaches (DESIGN 11).
 * The session roles resolve through the settings record: explicit override
 * over the factory role default (Claude CLI aliases) over the strong slot.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SESSION_ROLES, type UserSettings } from "../src/core/settings.ts";
import { resolveSessionRole } from "../src/core/settings-resolution.ts";
import { parseAgentSettingsBody } from "../src/server/settings-body.ts";
import { sanitizeUserSettings as sanitizeSettings } from "../src/core/settings.ts";

const cli: UserSettings = { version: 1, models: { strong: { model: { provider: "claude-code", id: "sonnet" }, thinkingLevel: "low" } } };
const other: UserSettings = { version: 1, models: { strong: { model: { provider: "openrouter", id: "glm" }, thinkingLevel: "low" } } };

describe("session roles", () => {
	it("lists the seven roles", () => {
		assert.deepEqual([...SESSION_ROLES], ["planner", "teacher", "prober", "tutor", "ask", "background", "explorer"]);
	});
	it("planner is opus/max on the Claude CLI", () => {
		assert.deepEqual(resolveSessionRole("planner", cli), { model: { provider: "claude-code", id: "opus" }, thinkingLevel: "max" });
	});
	it("teacher, prober, tutor, ask and background are sonnet/medium on the Claude CLI", () => {
		for (const r of ["teacher", "prober", "tutor", "ask", "background"] as const) {
			assert.deepEqual(resolveSessionRole(r, cli), { model: { provider: "claude-code", id: "sonnet" }, thinkingLevel: "medium" }, r);
		}
	});
	it("without the Claude CLI every role follows the strong slot (no alias to pick)", () => {
		for (const r of SESSION_ROLES) assert.deepEqual(resolveSessionRole(r, other), { model: { provider: "openrouter", id: "glm" }, thinkingLevel: "low" }, r);
	});
	it("no model anywhere resolves to nothing", () => {
		assert.equal(resolveSessionRole("teacher", null), undefined);
	});
	it("an explicit role override wins, each field independent", () => {
		const rec: UserSettings = { ...cli, agent: { sessionRoles: { teacher: { thinkingLevel: "high" }, planner: { model: { provider: "claude-code", id: "fable" } } } } };
		assert.deepEqual(resolveSessionRole("teacher", rec), { model: { provider: "claude-code", id: "sonnet" }, thinkingLevel: "high" });
		assert.deepEqual(resolveSessionRole("planner", rec), { model: { provider: "claude-code", id: "fable" }, thinkingLevel: "max" });
	});
	it("the record keeps well-formed role overrides and drops unknown roles", () => {
		const clean = sanitizeSettings({ version: 1, agent: { sessionRoles: { planner: { thinkingLevel: "high" }, nonsense: { thinkingLevel: "low" } } } })!;
		assert.deepEqual(clean.agent?.sessionRoles, { planner: { thinkingLevel: "high" } });
	});
	it("the write parser accepts session roles and rejects unknown ones", () => {
		const ok = parseAgentSettingsBody({ sessionRoles: { ask: { thinkingLevel: "low" } } });
		assert.ok(ok.ok && ok.settings.sessionRoles?.ask?.thinkingLevel === "low");
		assert.equal(parseAgentSettingsBody({ sessionRoles: { wizard: {} } }).ok, false);
	});
});
