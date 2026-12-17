/** Test helper: a whole CoursePlan as the replies a planner writing in parts would send (skeleton, then one reply per module). */
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { splitPlan } from "../src/core/plan-parts.ts";
import type { CoursePlan } from "../src/core/contracts/course-plan.ts";

export const reply = (name: string, args: object, id: string) => fauxAssistantMessage([fauxToolCall(name, args as never, { id })], { stopReason: "toolUse" });
export const skeletonReply = (plan: CoursePlan, id = "sk") => reply("submit_plan_skeleton", { skeleton: splitPlan(plan).skeleton }, id);
export const moduleReplies = (plan: CoursePlan, only?: string[], tag = "") => splitPlan(plan).parts.filter((p) => !only || only.includes(p.id)).map((p) => reply("submit_plan_module", { module: p }, `${p.id}${tag}`));
export const planReplies = (plan: CoursePlan, tag = "") => [skeletonReply(plan, `sk${tag}`), ...moduleReplies(plan, undefined, tag)];
