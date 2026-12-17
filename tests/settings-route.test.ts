import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { settingsRoute } from "../components/settings/settings-route.tsx";

describe("settingsRoute", () => {
	it("opens the dialog and lands on Today, never a new chat", () => {
		assert.deepEqual(settingsRoute(null), { to: "/today" });
		assert.deepEqual(settingsRoute("agent"), { section: "agent", to: "/today" });
	});
});
