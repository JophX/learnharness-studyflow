import { CLAUDE_CODE_PROVIDER } from "./contracts/claude-code.ts";
import { CURRENT_SETTINGS_VERSION, SESSION_ROLE_FACTORY, type ModelsSettings, type UserSettings } from "./settings.ts";

/**
 * First run needs no model picking. When the Claude CLI is there, an empty model slot is filled
 * from the factory role defaults (strong and vision = the teacher's model, cheap = the explorer's),
 * so a chat can start at once. Settings still change them; a slot the user has set is never touched.
 * Pure: the server decides whether the CLI is available and writes the result.
 */
export function defaultModelSlots(models: ModelsSettings | undefined, claudeAvailable: boolean): ModelsSettings | null {
	if (!claudeAvailable) return null;
	const pick = (role: "teacher" | "explorer") => ({ model: { provider: CLAUDE_CODE_PROVIDER, id: SESSION_ROLE_FACTORY[role].id }, thinkingLevel: SESSION_ROLE_FACTORY[role].thinkingLevel });
	const out: ModelsSettings = { ...(models ?? {}) };
	let changed = false;
	if (!out.strong?.model) { out.strong = { ...out.strong, ...pick("teacher") }; changed = true; }
	if (!out.cheap?.model) { out.cheap = { ...out.cheap, ...pick("explorer") }; changed = true; }
	if (!out.vision?.model) { out.vision = { ...out.vision, ...pick("teacher") }; changed = true; }
	return changed ? out : null;
}

/** The record with its empty slots defaulted, or null when nothing changes. */
export function withDefaultModels(record: UserSettings | null, claudeAvailable: boolean): UserSettings | null {
	const models = defaultModelSlots(record?.models, claudeAvailable);
	return models ? { ...(record ?? { version: CURRENT_SETTINGS_VERSION }), models } : null;
}
