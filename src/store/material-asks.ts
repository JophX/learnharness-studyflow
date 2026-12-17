/** The asks for missing course material the companion has already been told to make (once each, ever). data/companion/material-asks.json. */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

const FILE = () => path.join(PATHS.data, "companion", "material-asks.json");

export function materialAsked(): string[] {
	try {
		const j = JSON.parse(fs.readFileSync(FILE(), "utf8")) as unknown;
		return Array.isArray(j) ? j.filter((k): k is string => typeof k === "string") : [];
	} catch {
		return [];
	}
}

export function markMaterialAsked(key: string): void {
	const all = materialAsked();
	if (all.includes(key)) return;
	fs.mkdirSync(path.dirname(FILE()), { recursive: true });
	fs.writeFileSync(FILE(), JSON.stringify([...all, key], null, 1));
}
