// 8 Nov 2026, the user's policy: remember what they say they know; a topic that keeps coming up grows into the graph;
// review and quiet checks only for what matters (a course, a recurring topic), never "all these random small things".
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-knowledge-"));
process.env.LH_DATA_DIR = DATA;
const { onGraph } = await import("../src/core/concept-visibility.ts");
const { claimedNotShown } = await import("../src/store/self-report.ts");
const { mindTools } = await import("../src/agent/tools/mind.ts");
const { observationLog } = await import("../src/store/observe.ts");
const { projectView } = await import("../src/core/view.ts");

const base = { lessons: [], notes: [], links: [], state: "learning" as const };
const session = (id: string) => ({ id, title: id });

describe("what the knowledge graph shows", () => {
	it("a topic that came up once in passing stays off the graph; twice, it is on", () => {
		assert.equal(onGraph({ ...base, sessions: [session("a")] }), false);
		assert.equal(onGraph({ ...base, sessions: [session("a"), session("b")] }), true);
	});
	it("substance puts it on at once: a lesson, a document, a verdict, a claim", () => {
		assert.equal(onGraph({ ...base, sessions: [session("a")], lessons: [{ folder: "cg", folderTitle: "CG", id: "l1", title: "L", status: "todo" }] as never }), true);
		assert.equal(onGraph({ ...base, sessions: [], docs: [{}] as never }), true);
		assert.equal(onGraph({ ...base, sessions: [session("a")], notes: [{ kind: "known", said: "I work with RL" }] }), true);
		assert.equal(onGraph({ ...base, sessions: [session("a")], state: "solid" }), true);
	});
});

describe("what they say they know is saved", () => {
	it("a known note records a claim on each concept (a prior, never a grade)", async () => {
		const chats = { getChat: () => ({ messages: [], folder: undefined }), setFolder() {}, patchChat() {}, listChats: () => [], renameChat: () => ({}) } as never;
		await mindTools({ chatId: "c1", chatStore: chats }).mind_note!.execute("t", { kind: "known", said: "I work with RL", means: "Practitioner.", concepts: "reinforcement learning", topic: "AI" } as never);
		const claims = observationLog().filter((l) => l.source === "self-report" && l.item.includes("reinforcement learning"));
		assert.equal(claims.length, 1);
	});
	it("a claimed one-off topic is never quietly quizzed; a course or recurring one may be", () => {
		const concepts = ["reinforcement learning"];
		assert.deepEqual(claimedNotShown({ concepts }, 3, () => false), []);
		assert.deepEqual(claimedNotShown({ concepts }, 3, () => true), ["reinforcement learning"]);
	});
});

describe("a reply to a delivered result is shown", () => {
	it("after a send_to_user turn, the reply to a research brief renders as text, not hidden reasoning", () => {
		const a = (id: string, content: unknown[], stopReason = "stop") => ({ id, role: "assistant", content, stopReason, api: "x", provider: "x", model: "x", usage: {}, timestamp: 1 });
		const view = projectView([
			{ id: "u", role: "user", content: "what is upgo", timestamp: 1 },
			a("a1", [{ type: "toolCall", id: "s", name: "send_to_user", arguments: { message: "Looking it up." } }], "toolUse"),
			{ id: "r", role: "toolResult", toolCallId: "s", toolName: "send_to_user", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 2 },
			a("a2", [{ type: "text", text: "closing remark" }]),
			{ id: "m", role: "custom", customType: "subagent-result", content: "Research complete", display: false, timestamp: 3 },
			a("a3", [{ type: "text", text: "UPGO is the upgoing policy update." }]),
		] as never);
		const texts = view.flatMap((v) => v.parts).filter((p) => p.type === "text").map((p) => p.text);
		assert.ok(texts.includes("UPGO is the upgoing policy update."), JSON.stringify(texts));
	});
});
