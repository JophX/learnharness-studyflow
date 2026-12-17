/**
 * B01: course plans v2, one JSON file per course in data/plans/<slug>.json (DESIGN 15.1). Only file access lives
 * here; the folder file (store/folders.ts) points to it with planVersion: 2 and converts v1 text plans.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { CoursePlan } from "../core/contracts/course-plan.ts";

const PLANS = () => path.join(PATHS.data, "plans");

function planPath(slug: string): string {
	if (!/^[a-z0-9-]+$/.test(slug)) throw new Error(`Invalid course: ${slug}`);
	return path.join(PLANS(), `${slug}.json`);
}

export function readPlanFile(slug: string): CoursePlan | null {
	try {
		return JSON.parse(fs.readFileSync(planPath(slug), "utf8")) as CoursePlan;
	} catch {
		return null;
	}
}

/** Written whole, through a temporary file, so a crash never leaves half a plan. */
export function writePlanFile(slug: string, plan: CoursePlan): void {
	const file = planPath(slug);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(plan, null, 1) + "\n");
	fs.renameSync(tmp, file);
}
