/**
 * Guards for the PRESTANDA walk-through bugs: credits by free name are resolved, never rejected whole; a mind_note
 * verdict is per concept; a prober's question prose is bounced once.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-credit-names-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
const { resolveUnits } = await import("../src/core/know-check.ts");
const { knowCheckStep } = await import("../src/store/know-check.ts");
const { noteVerdicts } = await import("../src/store/concepts.ts");
const { mindTools } = await import("../src/agent/tools/mind.ts");
const { createProseAskGuard, sendToUserTool, endsWithQuestion } = await import("../src/agent/tools/send-to-user.ts");
const { observationLog } = await import("../src/store/observe.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const UNITS = [
	{ id: "memory", name: "memory" }, { id: "cache", name: "cache" }, { id: "tiling", name: "loop tiling" },
	{ id: "ooo", name: "out-of-order execution" }, { id: "pipeline", name: "pipelining" }, { id: "dep", name: "data dependency" },
	{ id: "bp", name: "branch prediction" }, { id: "tlb", name: "TLB" }, { id: "vm", name: "virtual memory" },
];

describe("resolveUnits", () => {
	it("matches by name, case and plural, and a compound name covers two units", () => {
		assert.deepEqual(resolveUnits(UNITS, "Caches").ids, ["cache"]);
		assert.deepEqual(resolveUnits(UNITS, "Loop Tiling").ids, ["tiling"]);
		assert.deepEqual(resolveUnits(UNITS, "TLB / virtual memory").ids.sort(), ["tlb", "vm"]);
		assert.deepEqual(resolveUnits(UNITS, "out-of-order execution and pipelining").ids.sort(), ["ooo", "pipeline"]);
		assert.deepEqual(resolveUnits(UNITS, "memory hierarchy / caches").ids.sort(), ["cache", "memory"]);
	});
	it("a name that matches nothing is reported with its nearest units", () => {
		const r = resolveUnits(UNITS, "prefetching and branch hints");
		assert.deepEqual(r.missed, ["prefetching", "branch hints"]);
		assert.equal(r.closest[0]?.id, "bp");
	});
});

describe("probe credits by free name", () => {
	it("applies every credit that resolves and keeps the rest as extras", () => {
		const dir = path.join(PATHS.data, "exams", "perf");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "skill-map.json"), JSON.stringify({ version: 1, folder: "perf", draft: false, updatedAt: "now", skills: UNITS.map((u) => ({ ...u, prerequisites: [], description: "", sources: [] })) }));
		const step = knowCheckStep("perf", [], { credits: [
			{ unit: "memory hierarchy / caches", level: "explain", ok: true },
			{ unit: "TLB / virtual memory", level: "recall", ok: false, note: "self-reported shaky" },
			{ unit: "quantum annealing", level: "recall", ok: true },
		] });
		assert.deepEqual(step.unknown, [], "nothing is dropped");
		assert.equal(step.extras[0]?.name, "quantum annealing", "an unmatched name is kept as an extra");
		const by = new Map(step.assessment.credits!.map((c) => [c.unit, c]));
		assert.equal(by.get("cache")?.ok, true);
		assert.equal(by.get("tlb")?.ok, false);
		assert.equal(by.get("vm")?.ok, false);
	});
});

describe("mind_note verdicts are per concept", () => {
	it("a concept called shaky is never credited correct, and old held notes still read", () => {
		const v = noteVerdicts({ concepts: "cache, TLB, virtual memory, tiling", solid: "cache, TLB", shaky: "TLB, virtual memory" });
		assert.deepEqual([...v], [["cache", "solid"], ["tlb", "shaky"], ["virtual memory", "shaky"], ["tiling", undefined]]);
		assert.deepEqual([...noteVerdicts({ concepts: "a, b", held: "solid" })], [["a", "solid"], ["b", "solid"]]);
	});
	it("writes one observation per verdict after a question, none for an untested or unmentioned concept", async () => {
		const messages = [{ role: "assistant", content: [{ type: "text", text: "What does the TLB hold?" }], timestamp: 1 }, { role: "user", content: "the cache keeps lines and the TLB maps virtual memory pages", timestamp: 2 }];
		const note = mindTools({ chatId: "c", chatStore: { getChat: () => ({ messages }) } as never }).mind_note!;
		await note.execute("id", { kind: "known", said: "the cache keeps lines and the TLB maps virtual memory pages", means: "y", concepts: "cache, TLB, virtual memory, tiling, paging policy", topic: "t", solid: "cache", shaky: "TLB, virtual memory, paging policy" } as never, undefined as never, undefined as never);
		const rows = observationLog().filter((r) => r.item.startsWith("note:c:"));
		const got = Object.fromEntries(rows.map((r) => [r.item.split(":")[2]!, r.correct]));
		assert.deepEqual(got, { cache: true, tlb: false, "virtual memory": false });
	});
});

describe("one question, once", () => {
	it("a prose message may end on a question; a card after it is dropped, a card after other prose is posed", async () => {
		assert.equal(endsWithQuestion("Step by step.\n\n**What happens when the CPU loads a value?**"), true);
		assert.equal(endsWithQuestion("Good, that is right."), false);
		const card = { name: "ask_user_question", execute: async () => ({ content: [{ type: "text", text: "posed" }], details: null }) } as never;
		const send = (g: ReturnType<typeof createProseAskGuard>, message: string) => g.wrapSend(sendToUserTool).execute("c", { message } as never, undefined as never, undefined as never);
		const ask = (g: ReturnType<typeof createProseAskGuard>) => (g.wrapQuestion(card) as { execute: (...a: unknown[]) => Promise<{ content: { text: string }[]; details?: { dropped?: boolean } }> }).execute("c", { question: "q" });
		const g1 = createProseAskGuard();
		assert.match(JSON.stringify(await send(g1, "What happens?")), /Shown to them/);
		const dropped = await ask(g1);
		assert.equal(dropped.details?.dropped, true);
		assert.match(dropped.content[0]!.text, /already ends on a question/);
		const g2 = createProseAskGuard();
		await send(g2, "Right. Next idea.");
		assert.equal((await ask(g2)).content[0]!.text, "posed");
	});
});

describe("one note never makes a concept solid", () => {
	it("a solid verdict on three concepts gives 0 solid; independent evidence does", async () => {
		const { conceptIndex } = await import("../src/server/learner-model.ts");
		const { observe } = await import("../src/store/observe.ts");
		const note = mindTools({ chatId: "c", chatStore: {} as never }).mind_note!;
		await note.execute("id", { kind: "known", said: "x", means: "y", concepts: "alpha, beta, gamma", topic: "t", solid: "alpha, beta, gamma" } as never, undefined as never, undefined as never);
		const solids = () => [...conceptIndex([]).values()].filter((c) => c.state === "solid").map((c) => c.name);
		assert.deepEqual(solids(), []);
		for (let i = 0; i < 6; i++) observe({ item: `ev:${i}`, source: "probe", kind: "free", correct: true, level: "apply", targets: [{ folder: "@concept", unit: "alpha", role: "primary", weight: 1 }] });
		assert.deepEqual(solids(), ["alpha"]);
	});
});

describe("one resolver for every concept name the model writes", () => {
	it("acronyms land on the course's concept, plurals on the singular, and an unknown name stays one stable free concept", async () => {
		const { resolverFor } = await import("../src/store/concepts.ts");
		const resolve = resolverFor([
			{ name: "translation lookaside buffer", keys: ["translation lookaside buffer"], aliases: ["TLB"] },
			{ name: "cache", keys: ["cache"], aliases: [] }, { name: "cache capacity", keys: ["cache capacity"], aliases: [] },
		]);
		assert.equal(resolve("tlb"), "translation lookaside buffer");
		assert.equal(resolve("TLB"), "translation lookaside buffer");
		assert.equal(resolve("The Caches"), "cache");
		assert.equal(resolve("cache capacity"), "cache capacity");
		assert.equal(resolve("C++"), "c++");
		assert.equal(resolve("  c++ "), resolve("C++"), "a free name has one form every time");
	});
	it("observe writes @concept targets under the resolved name", async () => {
		const { observe, observationLog } = await import("../src/store/observe.ts");
		const line = observe({ item: "t:free", source: "teacher", correct: true, targets: [{ folder: "@concept", unit: "The C++", role: "primary", weight: 0.5 }] });
		assert.equal(line.targets[0]!.unit, "c++");
		assert.ok(observationLog().some((l) => l.item === "t:free"));
	});
});
