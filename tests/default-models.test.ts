import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { defaultModelSlots, withDefaultModels } from "../src/core/default-models.ts";
import { slotsConfigured } from "../src/core/settings.ts";

describe("first run model defaults", () => {
	it("fills all three empty slots from the Claude CLI role defaults, so the app counts as configured", () => {
		const m = defaultModelSlots(undefined, true)!;
		assert.equal(m.strong?.model?.provider, "claude-code");
		assert.equal(m.strong?.model?.id, "sonnet");
		assert.equal(m.cheap?.model?.id, "haiku");
		assert.equal(m.vision?.model?.id, "sonnet");
		assert.equal(slotsConfigured(m), true);
	});
	it("never touches a slot the user has set, only the empty ones", () => {
		const m = defaultModelSlots({ strong: { model: { provider: "openai", id: "gpt-x" }, thinkingLevel: "high" } }, true)!;
		assert.deepEqual(m.strong, { model: { provider: "openai", id: "gpt-x" }, thinkingLevel: "high" });
		assert.equal(m.cheap?.model?.provider, "claude-code");
	});
	it("a level-only slot is inert, so it gets the tier model and level", () => {
		const m = defaultModelSlots({ cheap: { thinkingLevel: "high" } }, true)!;
		assert.equal(m.cheap?.model?.id, "haiku");
		assert.equal(m.cheap?.thinkingLevel, "low");
	});
	it("does nothing without the Claude CLI, or when everything is set", () => {
		assert.equal(defaultModelSlots(undefined, false), null);
		const full = defaultModelSlots(undefined, true)!;
		assert.equal(defaultModelSlots(full, true), null);
		assert.equal(withDefaultModels({ version: 1, models: full }, true), null);
	});
	it("keeps the rest of the record", () => {
		const r = withDefaultModels({ version: 1, general: {} as never }, true)!;
		assert.ok(r.general);
		assert.equal(slotsConfigured(r.models), true);
	});
});
