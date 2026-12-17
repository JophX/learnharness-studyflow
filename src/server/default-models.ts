import { withDefaultModels } from "../core/default-models.ts";
import type { UserSettings } from "../core/settings.ts";
import { settingsStore } from "../store/settings.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";

/**
 * First run: fill the empty model slots with the Claude CLI defaults (see core/default-models.ts), once,
 * so nothing waits on the user picking three models. Returns the settings record as it now stands.
 * A failure to write leaves the record as it was; the setup flow is still there as the fallback.
 */
export function ensureDefaultModels(): UserSettings | null {
	const record = settingsStore.readSettings();
	try {
		const next = withDefaultModels(record, claudeCodeAvailable());
		if (!next) return record;
		settingsStore.writeSettings(next);
		return settingsStore.readSettings() ?? next;
	} catch {
		return record;
	}
}
