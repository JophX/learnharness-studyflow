/**
 * POST /api/review, decided here so a test can drive it. A recall grade is evidence, so it is accepted only for a concept
 * that already has a card (a concept enters review by evidence, never by hand). "I know this" is a claim: { claim: true }
 * writes a self-report row, which no fold treats as an answer. No client can turn a claim into a grade.
 */
import { gradeExistingCard } from "../store/review.ts";
import { setRetentionChoice } from "../store/retention-choice.ts";
import { claimConcept } from "../store/self-report.ts";

export async function handleReviewPost(body: { name?: unknown; grade?: unknown; keep?: unknown; fade?: unknown; claim?: unknown }): Promise<{ status: number; json: unknown }> {
	if (typeof body.name !== "string" || !body.name.trim()) return { status: 400, json: { error: "Which concept?" } };
	if (body.keep === true || body.fade === true) {
		setRetentionChoice(body.name, body.keep === true ? "keep" : "fade");
		return { status: 200, json: { ok: true } };
	}
	if (body.claim === true) {
		claimConcept(body.name);
		return { status: 200, json: { ok: true, claim: true } };
	}
	const grade = Number(body.grade);
	if (![1, 2, 3, 4].includes(grade)) return { status: 400, json: { error: "grade must be 1 (again), 2 (hard), 3 (good) or 4 (easy)" } };
	const review = await gradeExistingCard(body.name, grade as 1 | 2 | 3 | 4);
	if (!review) return { status: 409, json: { error: "That concept has no card yet. A claim is not a recall: send { claim: true } to say you know it." } };
	return { status: 200, json: { review } };
}
