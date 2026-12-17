/**
 * THE COMPOSITION ROOT for storage — the single place concrete store
 * adapters are wired. Everything else (core, services, agents) codes against
 * the port types in core/ports.ts and receives instances through this
 * module. Swapping the fs adapter for SQLite later changes exactly this
 * file (and the adapter implementations in src/store/).
 */

import { chatStore } from "../store/chats.ts";
import { graphStore } from "../store/graph.ts";
import { sourceOrganizationStore } from "../store/source-organization.ts";
import { jobStore } from "../store/jobs.ts";
import { settingsStore } from "../store/settings.ts";
import { resolveSettings, type EffectiveSettings } from "../core/settings-resolution.ts";
import { syncCustomProvider } from "./custom-provider.ts";
import { onLibraryWrite } from "../store/library.ts";
import { setSetupSwitchSource } from "../agent/setup-prompts.ts";
/** The wired adapters. Satisfies core/graph.ts's GraphDeps structurally. */
export const stores = {
	chatStore,
	graphStore,
	sourceOrganizationStore,
	jobStore,
	settingsStore,
};

export type Stores = typeof stores;

/**
 * The resolved view of the settings record (core/settings-resolution.ts):
 * every knob concrete over its factory default — EXCEPT MODELS (BYOK all
 * the way down, owner 2026-09-22): no factory pins exist, so unset model
 * slots resolve to null and per-need refusal gates fire downstream. Read
 * fresh on every call — the record is a small file and turns are rare, so
 * no caching layer (stale toggles after a settings PUT would be worse).
 */
export function effectiveSettings(): EffectiveSettings {
	return resolveSettings(settingsStore.readSettings());
}

// Boot: the course-setup prompts honour the settings switches (setup/<name>.md overrides).
setSetupSwitchSource(() => effectiveSettings().agent.prompts ?? {});

// Boot: register the custom endpoint (when configured) into piModels(); the
// POST /api/custom-provider route re-syncs after every connect.
syncCustomProvider();

// Boot: a library write (documents added or moved) queues the homonym check for names shared by two courses that have no
// verdict yet. Never under the test runner (no model calls from tests) and never able to fail a write.
if (!process.env.NODE_TEST_CONTEXT && !process.env.LH_NO_AUTO_CURATE) {
	onLibraryWrite(() => { void import("./concept-curation.ts").then((m) => m.scheduleHomonymCheck()).catch(() => {}); });
	// ...and new concepts sort themselves into the map (embed, topics, links for the new ones only).
	onLibraryWrite(() => { void import("./concept-autosort.ts").then((m) => m.scheduleConceptSort()).catch(() => {}); });
}
