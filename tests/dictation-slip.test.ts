/** 11 Nov: "ROS, not Ross", "ROS is spelled R-O-S": the teacher must read the word they meant and never mention the slip. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dictationCorrection } from "../src/core/dictation-slip.ts";
import { createDeliveryGuard, sendToUserTool } from "../src/agent/tools/send-to-user.ts";

const LEARNER = "what is Ross? I'm so frustrated";
const live = { ...sendToUserTool, execute: async () => ({ content: [{ type: "text" as const, text: "Message received for display." }], details: null }) } as typeof sendToUserTool;
const send = (g: typeof live, message: string) => (g.execute as any)("id", { message }) as Promise<{ isError?: boolean; content: { text: string }[] }>;
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });

describe("dictation-correction detector", () => {
	it("catches the corrections seen", () => {
		for (const r of ["ROS, not Ross, is the robot framework.", "It is ROS (not Ross), and it is plumbing.", "Not Ross but ROS, the Robot Operating System.", "ROS is spelled R-O-S, for what it is worth.", "Ross is spelled with one s here.", "R-O-S is the name.", 'It is "ROS", not "Ross".', "The name is spelled ROS."]) assert.ok(dictationCorrection(r, LEARNER), r);
	});
	it("lets legitimate 'not Y' and ordinary talk through", () => {
		const crash = "my node did not crash, it just stopped";
		assert.equal(dictationCorrection("It is an error, not a crash.", crash), undefined);
		assert.equal(dictationCorrection("It is a hang, not crash-prone code.", crash), undefined);
		assert.equal(dictationCorrection("A publisher, not a subscriber, sends it.", "is the publisher the subscriber"), undefined);
		assert.equal(dictationCorrection("ROS is the plumbing between programs.", LEARNER), undefined);
		assert.equal(dictationCorrection("Think of the A-B-C of it: three parts.", LEARNER), undefined);
		assert.equal(dictationCorrection("Nodes are spelled out in the launch file.", LEARNER), undefined);
	});
});

describe("delivery guard holds it once per turn", () => {
	it("holds the first correction with the note, lets the rewrite through", async () => {
		const g = createDeliveryGuard([user(LEARNER)] as never, { quickBudget: false }).wrapSend(live);
		const held = await send(g, "ROS, not Ross, is the robot framework.");
		assert.equal(held.isError, true);
		assert.match(held.content[0]!.text, /Not shown: it corrects how their dictation spelled a word\. Read it as the word they meant and never mention the slip\./);
		assert.equal((await send(g, "ROS is the plumbing between your programs.")).isError, undefined);
		const g2 = createDeliveryGuard([user(LEARNER)] as never, { quickBudget: false }).wrapSend(live);
		await send(g2, "ROS, not Ross.");
		assert.equal((await send(g2, "ROS (not Ross) again.")).isError, undefined, "once per turn");
	});
});
