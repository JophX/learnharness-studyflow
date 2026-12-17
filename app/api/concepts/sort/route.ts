import { conceptSortStatus, runConceptSort } from "@/src/server";

export const dynamic = "force-dynamic";

/** Where the sorting stands: { running, phase, step, steps, waiting, error?, last? }. */
export async function GET() {
	return Response.json(conceptSortStatus());
}

/** "Sort now": starts the same pass the app runs by itself after new material (embed, topics, links for the new ideas) and returns at once; poll GET for progress. */
export async function POST() {
	void runConceptSort();
	return Response.json(conceptSortStatus());
}
