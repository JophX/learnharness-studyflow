import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { PlanToolResult, PlanTree } from "../../core/contracts.ts";
import type { ChatStore } from "../../core/ports.ts";
import { createTree, PlanTreeError } from "../../core/plan-tree.ts";
import { parseMermaidPlan } from "./mermaid-plan.ts";

/** The binding-id reminder riding plan_init's slim content (owner,
 *  2026-10-09): plan_init is the exact moment the node ids become
 *  load-bearing — every later quizzing call must reference one. The
 *  field-drop incidents (tools_fails_2) showed the turn's tail is where
 *  discipline slips; the reminder lands right there. */
// Names only the session's own quizzing tool (quiz OR explain, by mechanic): a prompt must never name a tool the session lacks.
export const planNodeIdsReminder = (quizTool: string): string =>
	`These are the plan's node ids — the only valid nodeId values for every ${quizTool} call from here on. Reference them exactly.`;

/** What the plan tools close over (the plan-tree half of the tool context). */
export interface PlanToolContext {
	chatId: string;
	/** The storage port plan tools persist through. */
	chatStore: ChatStore;
}

/**
 * The plan tool — AUTHOR-ONCE protocol (2026-09-03 design pass): the teacher
 * WRITES the map and never tracks progress. One tool, plan_init, takes the
 * whole dependency map as a mermaid `graph TD` block:
 *
 *   - call it ONCE right after the probe concludes, to present the map (the
 *     LEARNER'S ACCEPTANCE of the presented plan, not this call, ends
 *     planning — docs/archive/probe-teach-split.md §4)
 *   - statuses (current / visited / upcoming) are DERIVED from the quiz
 *     nodeId tags the teacher fires (contracts.ts derivePlanStatuses) — the
 *     teacher never declares them, and there is no "done" bookkeeping
 *   - re-call it any time the map is wrong: the new block replaces the tree
 *     wholesale. Node slugs are permanent — the map tracks nothing between
 *     rewrites
 *   - checks name the node they assess (quiz nodeId, validated against the
 *     live tree at the call boundary) — that tag is the only thing statuses
 *     derive from
 *
 * The former mutation tools (add/update/remove node/edge, set_current,
 * mark_done) are gone by design: restructuring is a rewrite, tracking is
 * derived. SERVER-SIDE with execute: parse → validate → persist. The
 * result is CONTEXT-SLIM (owner, context diet 2026-10-09): the model
 * WROTE the mermaid one message ago, so content never echoes the tree —
 * it carries the validated nodeIds + the binding-nodeId reminder (the
 * exact moment the ids become load-bearing); `details` keeps the full
 * tree for the record and the plan popup (latestTree reads it — the
 * agent-invisible channel, serializer-verified).
 */
const planInitInput = Type.Object({
	mermaid: Type.String({
		minLength: 1,
		description:
			"A mermaid graph block (any direction), e.g.:\ngraph TD\n  primitives[Number primitives] --> operators[Arithmetic operators] --> expressions[Evaluating expressions]\n" +
			"The only strict rule: ids are permanent lowercase slugs (a-z, 0-9, hyphens/underscores) — checks reference them via nodeId. " +
			"Titles are free single-line text; `-->` means 'from = prerequisite' (chains fine); no subgraphs, styles, or classes.",
	}),
	steps: Type.Optional(
		Type.Array(
			Type.Object({
				title: Type.String({ minLength: 1, description: "Plain-words name of the step, no ids." }),
				nodes: Type.Array(Type.String(), { minItems: 1, description: "Node slugs this step covers, each slug in at most one step." }),
				minutes: Type.Optional(Type.Number({ minimum: 5, maximum: 90, description: "Honest minutes for the step." })),
				gives: Type.Optional(Type.String({ description: "One sentence: what they can do afterwards, starting 'You can'." })),
			}),
			{ minItems: 1, maxItems: 6, description: "Optional: group the nodes into 3-5 right-sized steps in teaching order. The learner sees these, never the slugs." },
		),
	),
});

export function planTools(ctx: PlanToolContext, quizTool = "quiz"): Record<string, AgentTool<any>> {
	return {
		plan_init: {
			name: "plan_init",
			label: "plan_init",
			description:
				"Write or REWRITE this session's plan map — the dependency graph the learner follows live in the plan window. " +
				"Call once right after the probe concludes, to present the map; re-call whenever the map is wrong (the new block replaces the old tree). " +
				"A mermaid graph block (any direction): one node per line (`slug[Short Title]` — slugs are permanent lowercase ids: a-z, 0-9, hyphens/underscores), " +
				"`-->` edges meaning 'from must be understood before to' (chains fine). 5–15 nodes: a map, not a syllabus — one reasoning step per node, compress. " +
				"Also pass `steps` (3-5): the nodes grouped in teaching order, each with plain `title`, honest `minutes` and a `gives` sentence — this is what the learner sees. " +
				"Every check you fire names the node it assesses via `nodeId`; where the lesson stands derives from those tags.",
			parameters: planInitInput,
			execute: serverExecute("plan_init", planInitInput, async ({ mermaid, steps }) => {
				const { chatId, chatStore } = ctx;
				const record = chatStore.getChat(chatId);
				if (!record) return { ok: false, error: `Chat not found: ${chatId}` };
				// A lesson with a runbook has its map built from the runbook's steps (docs/LESSON_ARCHITECTURE.md 4.2).
				if (record.runbook) return { ok: false, error: "This lesson's map is built from its plan." };

				const parsed = parseMermaidPlan(mermaid);
				if (!parsed.ok || !parsed.plan) {
					// The parser collects every problem; the teacher fixes and retries.
					// No tree echo — the model needs the problems, not a restatement of
					// the map it is rewriting (owner, context diet 2026-10-09).
					return { ok: false, error: parsed.problems.join("\n") };
				}
				try {
					// createTree validates the structure (duplicate ids, missing
					// edge endpoints, self-loops, cycles → PlanTreeError).
					const made = createTree(parsed.plan.nodes, parsed.plan.edges);
					const known = new Set(made.nodes.map((n) => n.id));
					const seen = new Set<string>();
					for (const s of steps ?? []) {
						for (const id of s.nodes) {
							if (!known.has(id)) return { ok: false, error: `Step "${s.title}" names unknown node "${id}". Use the slugs from the map.` };
							if (seen.has(id)) return { ok: false, error: `Node "${id}" is in two steps. Each node belongs to one step.` };
							seen.add(id);
						}
					}
					const next = steps?.length ? { ...made, steps: steps.map((s) => ({ title: s.title, nodes: s.nodes, ...(s.minutes ? { minutes: Math.round(s.minutes) } : {}), ...(s.gives ? { gives: s.gives } : {}) })) } : made;
					chatStore.saveTree(chatId, next);
					// Context diet: content = the validated nodeIds + the reminder (the
				// ids just became binding for every quizzing call); details =
					// the full tree for the record/UI — the plan popup's latestTree
					// seam, agent-invisible (the serializer sends content only).
					return {
						text: JSON.stringify({
							ok: true,
							nodeIds: next.nodes.map((n) => n.id),
							reminder: planNodeIdsReminder(quizTool),
						}),
						details: { ok: true, tree: next },
					};
				} catch (err) {
					if (err instanceof PlanTreeError) return { ok: false, error: err.message };
					throw err;
				}
			}),
		},
	};
}