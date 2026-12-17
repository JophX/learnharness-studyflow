/** The learner's answers to the fading warning (rule 41): keep a concept fresh, or let it fade to a summary. data/review/keep.json. */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

export type Choice = "keep" | "fade";
const FILE = () => path.join(PATHS.data, "review", "keep.json");

export function retentionChoices(): Record<string, Choice> {
	try {
		return JSON.parse(fs.readFileSync(FILE(), "utf8")) as Record<string, Choice>;
	} catch {
		return {};
	}
}

export function setRetentionChoice(name: string, choice: Choice | undefined): void {
	const all = retentionChoices();
	if (choice) all[name] = choice;
	else delete all[name];
	fs.mkdirSync(path.dirname(FILE()), { recursive: true });
	fs.writeFileSync(FILE(), JSON.stringify(all, null, 1));
}
