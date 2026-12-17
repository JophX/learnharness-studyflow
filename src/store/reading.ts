/**
 * Where you stopped reading each document: the section at the top of the page when you last read it.
 *   library/reading.json   doc id -> { section, index, of, at }
 * Today's "Pick up reading" opens each document there. Kept apart from the library index on purpose:
 * reading is not an edit (the index's updatedAt drives concept extraction's cache).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

export interface ReadingPlace {
	section: string;
	/** 0-based position of that section, and how many the document has. */
	index: number;
	of: number;
	at: string;
}

const FILE = () => path.join(PATHS.data, "library", "reading.json");

export function readingPlaces(): Record<string, ReadingPlace> {
	try {
		const parsed = JSON.parse(fs.readFileSync(FILE(), "utf8")) as Record<string, ReadingPlace>;
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

/** Record the place. Every document keeps its place (a place is a few bytes; no cap drops an old one). */
export function markReading(doc: string, place: Omit<ReadingPlace, "at">, now = new Date()): ReadingPlace {
	const all = readingPlaces();
	const entry: ReadingPlace = { section: place.section, index: Math.max(0, Math.floor(place.index)), of: Math.max(1, Math.floor(place.of)), at: now.toISOString() };
	all[doc] = entry;
	fs.mkdirSync(path.dirname(FILE()), { recursive: true });
	const tmp = `${FILE()}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(all, null, 1));
	fs.renameSync(tmp, FILE());
	return entry;
}

/** A deleted document's place goes with it. */
export function forgetReading(doc: string): void {
	const all = readingPlaces();
	if (!(doc in all)) return;
	delete all[doc];
	fs.writeFileSync(FILE(), JSON.stringify(all, null, 1));
}
