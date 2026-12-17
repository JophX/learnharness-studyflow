/**
 * The learner's memory written from conversations (10 Nov 2026, "He has nothing about me"): the pure parts (parse, caps,
 * transcript, the recent block), the dedupe and size gate (addFacts), the extractor's budget and loop guards, and that
 * every kind of session starts with who the learner is and what was done together lately.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lmx-"));
process.env.LH_DATA_DIR = DATA;
const X = await import("../src/core/learner-memory-extract.ts");
const { similarNote } = await import("../src/core/memory.ts");
const { memoryNotes, addFacts, importFacts, forgetNote, noteForgotten, removedNotes, updateAutoNote, coreNotes } = await import("../src/store/learner-memory.ts");
const FA = await import("../src/store/learner-facts.ts");
const R = await import("../src/core/learner-recall.ts");
const H = await import("../src/store/learner-history.ts");
const M = await import("../src/server/learner-memory.ts");
const { stores } = await import("../src/server/stores.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { sessionContextFor } = await import("../src/server/context-pack.ts");
const { companionContextFor } = await import("../src/server/companion.ts");
const { mindTools } = await import("../src/agent/tools/mind.ts");
const { saveProfile } = await import("../src/store/learner.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const NOW = new Date("2026-11-10T12:00:00Z");
const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }], timestamp: Date.now() }) as never;
const chatWith = (title: string, lines: string[], kind?: "companion") => {
	const c = stores.chatStore.createChat(title, kind);
	stores.chatStore.saveMessages(c.id, lines.flatMap((l, i) => [newUserMessage(l), assistant(`Reply ${i}.`)]));
	return c.id;
};
const reply = (o: object) => JSON.stringify(o);

describe("the extraction answer", () => {
	it("is parsed tolerantly and capped", () => {
		const x = X.parseExtraction(`Here you go:\n\`\`\`json\n${reply({ facts: ["- Trains a bot for Zero Hour.", "a", ...Array.from({ length: 9 }, (_, i) => `Fact number ${i} about them.`)], digest: "x".repeat(900), topics: ["CG"], updates: [{ old: "bot", text: "Trains two bots." }, { old: "a", text: "b" }, { old: "c", text: "d" }] })}\n\`\`\``)!;
		assert.equal(x.facts.length, X.MAX_FACTS_PER_RUN);
		assert.equal(x.facts[0], "Trains a bot for Zero Hour.");
		assert.ok(x.digest.length <= X.DIGEST_MAX_CHARS);
		assert.equal(x.updates.length, X.MAX_UPDATES_PER_RUN);
	});
	it("refuses what is not usable", () => {
		assert.equal(X.parseExtraction("no json"), null);
		assert.equal(X.parseExtraction("{ broken"), null);
		assert.equal(X.parseExtraction(reply({ facts: [], digest: "", topics: [] })), null);
		assert.ok(X.parseExtraction(reply({ digest: "They planned the day." })));
	});
	it("reads the learner's words in full, shortens the teacher, drops tool noise, and stays inside the cap", () => {
		const md = `### Learner\n\n${"i have not done anything in CG ".repeat(10)}\n\n### Tool\n\n*course_info result delivered*\n\n### Teacher\n\n${"A long reply. ".repeat(100)}`;
		const t = X.compactTranscript(md);
		assert.match(t, /^LEARNER: i have not done anything in CG/);
		assert.ok(!/Tool|course_info/.test(t));
		assert.ok(t.length < 1000, `teacher text is shortened (${t.length})`);
		assert.ok(X.compactTranscript(`### Learner\n\n${"word ".repeat(9000)}\n\n### Learner\n\n${"end ".repeat(3000)}`).length <= X.TRANSCRIPT_MAX_CHARS + 20);
	});
	it("reads only a chat where the learner said something", () => {
		assert.equal(X.worthReading([newUserMessage("hi")], 0), false);
		assert.equal(X.worthReading([newUserMessage("i have a meeting with a friend tomorrow")], 0), true);
		assert.equal(X.worthReading([newUserMessage("i have a meeting with a friend tomorrow")], 1), false, "nothing after what was read");
		assert.equal(X.worthReading([{ role: "toolResult", content: [{ type: "text", text: JSON.stringify({ kind: "free", text: "because the publisher does not know the subscribers" }) }] }], 0), true, "a lesson answer is theirs too");
	});
});

describe("the recent block", () => {
	const e = (id: string, daysAgo: number, digest = "Went through topics.", title = `Chat ${id}`): import("../src/core/learner-memory-extract.ts").HistoryEntry =>
		({ chatId: id, at: new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString(), title, kind: "teach", digest, topics: [], upto: 3, runs: 1 });
	it("is newest first, leaves out the asking chat, the empty and the old, and says when", () => {
		const b = X.recentBlock([e("a", 1), e("b", 0.2), e("c", 2, ""), e("d", 90), e("me", 0)], NOW, "me");
		const lines = b.split("\n").filter((l) => l.startsWith("- "));
		assert.equal(lines.length, 2);
		assert.match(lines[0]!, /earlier today, "Chat b"/);
		assert.match(lines[1]!, /yesterday, "Chat a"/);
		assert.equal(X.recentBlock([], NOW), "");
	});
	it("has a hard size cap whatever there is", () => {
		const many = Array.from({ length: 30 }, (_, i) => e(`k${i}`, i * 0.5, "word ".repeat(200), "T".repeat(300)));
		const b = X.recentBlock(many, NOW);
		assert.ok(b.length <= X.RECENT_BLOCK_MAX_CHARS, `${b.length}`);
		assert.ok(b.split("\n").length - 1 <= X.RECENT_MAX_ENTRIES);
	});
});

describe("the same fact in other words", () => {
	it("is caught, and a different fact is not", () => {
		assert.ok(similarNote("Trains an imitation learning bot for Zero Hour.", "Trains a bot for Zero Hour with imitation learning"));
		assert.ok(similarNote("Studies at university.", "studies at university!"));
		assert.ok(!similarNote("Likes reinforcement learning.", "Likes playing strategy games."));
		assert.ok(!similarNote("Works nights.", "Studies at night schools."));
	});
});

describe("addFacts: one gate for every fact written from outside", () => {
	const texts = () => FA.tailFacts().map((f) => f.text);
	it("puts what a chat taught into the tail, skips duplicates by meaning, and leaves the learner's notes alone", () => {
		const notes = memoryNotes();
		const r = addFacts(["Trains an imitation learning bot for Zero Hour.", "Studies at university, in English and Swedish."], { source: "auto", now: NOW, chat: "c1", folder: "ai" });
		assert.deepEqual(r.added, ["Trains an imitation learning bot for Zero Hour."]);
		assert.equal(r.duplicates.length, 1, "the seed already says they study at university");
		assert.deepEqual(memoryNotes(), notes, "the card did not grow");
		assert.ok(texts().includes("Trains an imitation learning bot for Zero Hour."));
		assert.equal(addFacts(["Trains a bot for Zero Hour using imitation learning"], { source: "auto", chat: "c1" }).added.length, 0);
	});
	it("a repeat from ANOTHER chat strengthens the fact, and a strong fact joins the card", () => {
		assert.equal(FA.tailFacts().find((f) => /Zero Hour/.test(f.text))!.seen, 1);
		addFacts(["Trains a bot for Zero Hour using imitation learning"], { source: "auto", chat: "c2", now: NOW });
		assert.equal(FA.tailFacts().find((f) => /Zero Hour/.test(f.text))!.seen, 2);
		assert.match(coreNotes(), /Zero Hour/, "seen in two chats: in the card");
	});
	it("holds hundreds of facts with no eviction, and the card stays small", () => {
		const base = FA.tailFacts().length;
		const words = ["river", "lantern", "compiler", "violin", "glacier", "tensor", "harbor", "pigment", "orbit", "quartz", "saddle", "meadow"];
		for (let i = 0; i < 300; i++) addFacts([`Fact about ${words[i % 12]} and ${words[(i * 5 + 3) % 12]}-${i} thing${i * 13} number${i * 7}`], { source: "auto", chat: `h${i}`, now: new Date(NOW.getTime() + i) });
		assert.equal(FA.tailFacts().length, base + 300);
		assert.ok(R.CARD_MAX_TOKENS >= Math.ceil(coreNotes().length / 4) - 400, "the card does not grow with the tail");
		assert.ok(coreNotes().split("\n").length < 20);
	});
	it("never writes back what the learner removed", () => {
		saveProfile("- Likes demos.");
		addFacts(["Prefers working at night."], { source: "auto" });
		assert.ok(forgetNote("working at night").ok, "a picked-up fact can be forgotten by name");
		assert.ok(!texts().some((t) => /working at night/.test(t)));
		assert.equal(addFacts(["Prefers to work late at night."], { source: "auto" }).added.length, 0);
		noteForgotten(removedNotes(["Likes demos.", "Hates slides."], ["Likes demos."]));
		assert.equal(addFacts(["Hates slides."], { source: "auto" }).added.length, 0);
	});
	it("lets a model rewrite only its own fact", () => {
		importFacts(["Typed by the coordinator: works Tuesdays at the lab."]);
		addFacts(["Works mornings at a cafe."], { source: "auto" });
		assert.ok(updateAutoNote("works mornings", "Works evenings at a cafe now.").ok);
		assert.ok(texts().includes("Works evenings at a cafe now."));
		assert.equal(updateAutoNote("works tuesdays", "Changed by a model").ok, false);
		assert.equal(updateAutoNote("Likes demos", "Changed by a model").ok, false, "the card's notes are the learner's");
	});
});

describe("the tiers: card, retrieved, deep recall", () => {
	const chatEntry = (id: string, daysAgo: number, title: string, digest: string, folder?: string) => ({ chatId: id, at: new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString(), title, kind: "teach", digest, topics: [], upto: 3, runs: 1, ...(folder ? { folder } : {}) });
	const fact = (id: string, text: string, folder?: string, seen = 1, source: "auto" | "import" = "auto"): import("../src/core/learner-recall.ts").Fact => ({ id, text, at: NOW.toISOString(), source, seen, ...(folder ? { folder } : {}) });
	it("retrieves the few that fit THIS chat, under a hard cap, however many exist", () => {
		const facts = [
			fact("a", "Is revising the rasterizer and the OpenGL pipeline for the graphics exam.", "cg"),
			fact("b", "Studies ROS with a friend on Thursdays."),
			...Array.from({ length: 400 }, (_, i) => fact(`n${i}`, `Unrelated fact ${i} about gardening, sailing${i} and pottery${i * 3}.`)),
		];
		const entries = [
			chatEntry("c1", 3, "Rasterizer", "Worked through which pixels a triangle covers; stuck on edge functions.", "cg"),
			chatEntry("c2", 20, "ROS topics", "Covered publish and subscribe with TurtleSim."),
			...Array.from({ length: 300 }, (_, i) => chatEntry(`z${i}`, 30 + i, `Old chat ${i}`, `Talked about gardening plan ${i} and pottery${i}.`)),
		];
		const out = R.retrieveBlock({ text: "Rasterizer lesson: the OpenGL pipeline", folder: "cg" }, facts, entries, { now: NOW, exceptChatId: "me" });
		assert.ok(out.length <= R.RETRIEVE_MAX_CHARS, `${out.length}`);
		assert.match(out, /rasterizer and the OpenGL pipeline/);
		assert.match(out, /edge functions/);
		assert.ok(!/gardening/.test(out.split("\n").slice(1).filter((l) => !/yesterday|days ago|ago|\d+ \w+,/.test(l)).join("\n")), "unrelated facts stay out");
		const small = R.retrieveBlock({ text: "Rasterizer lesson: the OpenGL pipeline", folder: "cg" }, facts.slice(0, 2), entries.slice(0, 2), { now: NOW });
		assert.ok(out.length <= R.RETRIEVE_MAX_CHARS && small.length <= R.RETRIEVE_MAX_CHARS);
	});
	it("always offers the newest earlier chats, even when nothing matches; and nothing when there is nothing", () => {
		const out = R.retrieveBlock({ text: "zebra quantum" }, [], [chatEntry("c1", 1, "ROS nodes", "Went through ROS topics."), chatEntry("c2", 2, "CG", "Did the rasterizer."), chatEntry("c3", 3, "Maths", "Did integrals.")], { now: NOW });
		assert.match(out, /ROS nodes/);
		assert.match(out, /"CG"/);
		assert.ok(!/Maths/.test(out));
		assert.equal(R.retrieveBlock({ text: "x" }, [], [], { now: NOW }), "");
	});
	it("imported facts rank first among equals and are in the card first", () => {
		const facts = [fact("a", "Likes strategy games a lot.", undefined, 3), fact("b", "Lives in Gothenburg with a flatmate.", undefined, 1, "import")];
		const card = R.cardFacts(facts);
		assert.equal(card[0]!.id, "b");
		assert.equal(R.cardFacts(facts, 0).length, 0, "no room, nothing promoted");
		assert.equal(card.length, 2, "the promoted facts have a room of their own: the learner's notes do not use it up");
	});
	it("the query is the chat's title, course and the learner's own words", () => {
		const q = R.queryText({ title: "Rasterizer", folder: "computer-graphics", messages: [newUserMessage("why is my triangle empty"), assistant("x")] });
		assert.match(q, /Rasterizer computer graphics why is my triangle empty/);
		assert.equal(R.queryText(undefined), "");
	});
	it("deep recall searches every fact and old digest: mind_read({recall})", async () => {
		H.putHistory(chatEntry("old-sail", 200, "Sailing trip", "Talked about learning to sail in Stockholm's archipelago this summer."));
		addFacts(["Sails dinghies in the Stockholm archipelago."], { source: "auto", chat: "s1" });
		const chat = stores.chatStore.createChat("Anything");
		const tools = mindTools({ chatId: chat.id, chatStore: stores.chatStore } as never);
		const out = ((await tools.mind_read!.execute("t", { recall: "sailing archipelago" } as never)) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
		assert.match(out, /Sailing trip/);
		assert.match(out, /dinghies/);
		const none = ((await tools.mind_read!.execute("t", { recall: "xylophone" } as never)) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
		assert.match(none, /Nothing remembered/);
	});
});

describe("compaction: merge, never evict", () => {
	const mk = (id: string, text: string, source: "auto" | "import" = "auto"): import("../src/core/learner-recall.ts").Fact => ({ id, text, at: NOW.toISOString(), source, seen: 1, chat: id });
	it("groups only overlapping AUTO facts, and checks the model's merges against the groups", () => {
		const facts = [mk("1", "Studies ROS with a friend from university on Thursdays."), mk("2", "Goes to ROS sessions with a university friend."), mk("3", "Plays the violin in an orchestra."), mk("4", "Studies ROS with a friend from university.", "import")];
		const groups = R.compactionGroups(facts);
		assert.equal(groups.length, 1);
		assert.deepEqual(groups[0]!.map((f) => f.id).sort(), ["1", "2"], "the imported fact and the unrelated one are left out");
		const merges = R.parseCompaction(JSON.stringify({ merged: [{ group: 1, ids: [1, 2], text: "Studies ROS with a university friend on Thursdays, going through nodes." }, { group: 1, ids: [1, 9], text: "bad" }, { group: 7, ids: [1, 2], text: "bad group" }] }), groups);
		assert.equal(merges.length, 1);
		assert.equal(R.parseCompaction("no json", groups).length, 0);
		const m = R.mergedFact(merges[0]!, "new");
		assert.equal(m.seen, 2);
		assert.deepEqual(m.from!.sort(), ["1", "2"]);
	});
	it("one logged call merges the tail, keeps the learner's and imported facts, and is throttled", async () => {
		M.resetMemoryState();
		const before = FA.readFactBook();
		FA.writeFactBook({ facts: [], ...(before.compaction ? {} : {}) });
		FA.writeFactBook({ facts: [{ id: "imp", text: "Studies ROS in a robotics course alongside a friend.", at: NOW.toISOString(), source: "import", seen: 1 }] });
		addFacts(["Studies ROS with a friend from university on Thursdays.", "Goes to ROS sessions with a university friend.", "Plays violin in an orchestra every week."], { source: "auto", chat: "k1", now: NOW });
		let calls = 0;
		const restore = M.setExtractor(async (_s, p) => { calls++; assert.match(p, /GROUP 1/); return reply({ merged: [{ group: 1, ids: [1, 2], text: "Studies ROS with a university friend on Thursdays and goes to sessions." }] }); });
		try {
			assert.equal((await M.compactMemory(NOW)).ok, false, "the tail is small: no call");
			assert.equal(calls, 0);
			const r = await M.compactMemory(NOW, { force: true });
			assert.ok(r.ok && r.merged === 1 && r.removed === 1, JSON.stringify(r));
			assert.equal(calls, 1);
			const t = FA.tailFacts().map((f) => f.text);
			assert.ok(t.includes("Studies ROS with a university friend on Thursdays and goes to sessions."));
			assert.ok(t.includes("Plays violin in an orchestra every week."));
			assert.ok(t.some((x) => /alongside a friend/.test(x)), "the imported fact stayed");
			assert.equal(FA.tailFacts().length, 3, "1 merged + the violin + the imported");
		} finally { restore(); }
	});
	it("a failed compaction is not retried at once", async () => {
		M.resetMemoryState();
		FA.writeFactBook({ facts: [] });
		addFacts(["Studies ROS with a friend from university on Thursdays.", "Goes to ROS sessions with a university friend."], { source: "auto", chat: "k1" });
		let calls = 0;
		const restore = M.setExtractor(async () => { calls++; throw new Error("cut off for length"); });
		try {
			assert.equal((await M.compactMemory(NOW, { force: true })).ok, false);
			assert.equal((await M.compactMemory(NOW, { force: true })).ok, false);
			assert.equal(calls, 1);
		} finally { restore(); }
	});
});

describe("the extractor", () => {
	it("writes the facts and the digest from a chat, reads only what is new, and logs nothing about a quiet chat", async () => {
		M.resetMemoryState();
		saveProfile("- Likes demos.");
		const id = chatWith("Plan and ROS", ["i have personal study with a mate at uni, we are familiarising ourselves with ros", "i train an imitation learning bot for zero hour, c&c generals"]);
		const prompts: string[] = [];
		const restore = M.setExtractor(async (_s, p) => { prompts.push(p); return reply({ facts: ["Studies ROS with a mate from university.", "Trains an imitation learning bot for Zero Hour."], digest: "Planned the day and started ROS basics.", topics: ["ROS"] }); });
		try {
			const r = await M.extractChat(id, NOW);
			assert.ok(r.ok);
			assert.deepEqual((r as { added: string[] }).added.length, 2);
			assert.ok(FA.tailFacts().some((f) => f.text === "Studies ROS with a mate from university." && f.chat === id));
			assert.equal(H.historyEntry(id)?.digest, "Planned the day and started ROS basics.");
			assert.equal(H.historyEntry(id)?.upto, 4);
			assert.match(prompts[0]!, /LEARNER: i have personal study/);
			const again = await M.extractChat(id, NOW);
			assert.equal(again.ok, false, "nothing new, so no second call");
			assert.equal(prompts.length, 1);
		} finally { restore(); }
	});
	it("picks up new messages, tells the model what the chat held before, and stops at the per-chat cap", async () => {
		M.resetMemoryState();
		const id = chatWith("Long chat", ["first thing i said about my life here"]);
		const prompts: string[] = [];
		const restore = M.setExtractor(async (_s, p) => { prompts.push(p); return reply({ facts: [], digest: `Digest ${prompts.length}.` }); });
		try {
			let ran = 0;
			for (let i = 0; i < X_MAX() + 3; i++) {
				const c = stores.chatStore.getChat(id)!;
				stores.chatStore.saveMessages(id, [...c.messages, newUserMessage(`message number ${i} that says something real`), assistant("ok")]);
				if ((await M.extractChat(id, NOW)).ok) ran++;
			}
			assert.equal(ran, X.MAX_RUNS_PER_CHAT);
			assert.match(prompts[1]!, /WHAT THIS CHAT HELD BEFORE THE PART BELOW:\nDigest 1\./);
			assert.ok(!/first thing i said/.test(prompts[1]!), "only the new part is read");
		} finally { restore(); }
	});
	it("does not retry after a failure or an unusable answer, and never sends a call over the day's budget", async () => {
		M.resetMemoryState();
		const id = chatWith("Fails", ["something personal that the learner shared here"]);
		let calls = 0;
		const bad = M.setExtractor(async () => { calls++; throw new Error("cut off for length"); });
		try {
			assert.match(((await M.extractChat(id, NOW)) as { why: string }).why, /the model failed/);
			assert.equal((await M.extractChat(id, NOW)).ok, false);
			assert.equal(calls, 1, "backed off, not retried");
		} finally { bad(); }
		M.resetMemoryState();
		const junk = M.setExtractor(async () => { calls++; return "I cannot do that"; });
		try {
			assert.match(((await M.extractChat(id, NOW)) as { why: string }).why, /unusable/);
			assert.equal((await M.extractChat(id, NOW)).ok, false);
			assert.equal(calls, 2);
		} finally { junk(); }
		M.resetMemoryState();
		const FAR = new Date(NOW.getTime() + 5 * 86_400_000);
		for (let i = H.callsToday(FAR); i < X.MAX_RUNS_PER_DAY; i++) H.countCall(FAR);
		const never = M.setExtractor(async () => { calls++; return reply({ digest: "x" }); });
		try {
			assert.match(((await M.extractChat(id, FAR)) as { why: string }).why, /budget/);
			assert.equal(calls, 2);
		} finally { never(); }
	});
	it("dry run writes nothing", async () => {
		M.resetMemoryState();
		const id = chatWith("Dry", ["a long thing the learner said about their week"]);
		const notes = FA.tailFacts().length;
		const restore = M.setExtractor(async () => reply({ facts: ["Has a busy week."], digest: "Talked about the week." }));
		try {
			const r = await M.extractChat(id, NOW, { dryRun: true });
			assert.ok(r.ok && (r as { added: string[] }).added[0] === "Has a busy week.");
			assert.equal(FA.tailFacts().length, notes);
			assert.equal(H.historyEntry(id), undefined);
		} finally { restore(); }
	});
	it("a sweep reads the quiet, unread chats, newest first, at most its cap, and stops when the model is broken", async () => {
		M.resetMemoryState();
		const ids = [1, 2, 3, 4, 5].map((i) => chatWith(`Sweep ${i}`, [`something the learner shared number ${i} with real words`]));
		let calls = 0;
		const ok = M.setExtractor(async () => { calls++; return reply({ digest: "Did something." }); });
		try {
			const later = new Date(Date.now() + 10 * 60_000);
			const read = await M.sweepMemory(later, { force: true });
			assert.ok(read.length <= M.SWEEP_MAX_CALLS && calls <= M.SWEEP_MAX_CALLS);
			assert.deepEqual(await M.sweepMemory(later), [], "throttled");
		} finally { ok(); }
		void ids;
	});
});

describe("every kind of chat starts knowing the learner", () => {
	it("a session and the companion get the notes and what was done lately, but not the chat's own digest", async () => {
		M.resetMemoryState();
		saveProfile("- Trains an imitation learning bot for Zero Hour.");
		H.putHistory({ chatId: "old1", at: new Date(NOW.getTime() - 86_400_000).toISOString(), title: "ROS nodes", kind: "teach", digest: "Went through ROS topics and TurtleSim; got the pub/sub idea.", topics: ["ROS"], upto: 4, runs: 1 });
		H.putHistory({ chatId: "me", at: NOW.toISOString(), title: "This one", kind: "teach", digest: "My own digest.", topics: [], upto: 4, runs: 1 });
		const ctx = await sessionContextFor({ title: "Quick question about ROS", messages: [] } as never, "me", [], NOW);
		assert.ok(ctx!.startsWith("# Who the learner is"));
		assert.match(ctx!, /Zero Hour/);
		assert.match(ctx!, /yesterday, "ROS nodes": Went through ROS topics/);
		assert.ok(!/My own digest/.test(ctx!));
		const planning = stores.chatStore.createChat("Plan the week around ROS", "companion");
		const comp = await companionContextFor(NOW, { range: async () => ({ blocks: [], stale: false, connected: false }), work: () => [] }, planning.id);
		assert.match(comp, /Zero Hour/);
		assert.match(comp, /ROS nodes/);
	});
	it("mind_read with no concepts yet is never a bare header: it holds who they are and the earlier chats", async () => {
		const chat = stores.chatStore.createChat("Catch-up: ROS");
		const tools = mindTools({ chatId: chat.id, chatStore: stores.chatStore } as never);
		const out = ((await tools.mind_read!.execute("t", {} as never)) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
		assert.match(out, /Who the learner is/);
		assert.match(out, /Zero Hour/);
		assert.match(out, /Planned the day and started ROS basics/);
		assert.ok(!/context pack\)\nMore on any idea/.test(out), "no empty pack header");
		const all = ((await tools.mind_read!.execute("t", { all: true } as never)) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
		assert.match(all, /EARLIER CHATS/);
	});
});
const X_MAX = () => X.MAX_RUNS_PER_CHAT;

describe("the import path for facts someone already knows", () => {
	it("a dry run writes nothing; a real import dedupes, and the extractor never evicts or rewrites an imported note", () => {
		const before = memoryNotes();
		const fact = "Lives in Sweden and studies a master's in computer science.";
		const dry = importFacts([fact], { dryRun: true });
		assert.deepEqual(dry.added, [fact]);
		assert.deepEqual(memoryNotes(), before, "dry run changed the notes");
		assert.deepEqual(importFacts([fact]).added, [fact]);
		assert.equal(importFacts([fact]).added.length, 0, "the same fact twice");
		assert.equal(importFacts(["Studies a master's degree in computer science, living in Sweden"]).added.length, 0, "the same fact in other words");
		assert.equal(updateAutoNote(fact, "Something else entirely.").ok, false, "a model rewrote an imported note");
	});
});

describe("facts say what sort of thing they are, whether they were said or shown, and when", () => {
	it("the extractor's typed facts are parsed (an unknown kind is dropped, a plain sentence still works) and kept by addFacts", () => {
		const x = X.parseExtraction(reply({ facts: [{ text: "Built a software rasteriser in C++", kind: "built", basis: "shown" }, { text: "Prefers worked examples before theory", kind: "nonsense", basis: "said" }, "Lives in Gothenburg with a flatmate"], digest: "d" }))!;
		assert.deepEqual(x.typed.map((f) => [f.kind, f.basis]), [["built", "shown"], [undefined, "said"], [undefined, undefined]]);
		assert.deepEqual(x.facts.length, 3);
		addFacts(x.typed, { source: "auto", chat: "t1", now: NOW });
		const f = FA.tailFacts().find((t) => /rasteriser/.test(t.text))!;
		assert.equal(f.kind, "built");
		assert.equal(f.basis, "shown");
	});
	it("a printed fact carries its date and basis, and the heading says newer wins and said is not shown", () => {
		const f = { id: "t", text: "Built a software rasteriser in C++", folder: "cg", seen: 2, source: "auto" as const, basis: "shown" as const, at: "2026-11-09T09:00:00Z" };
		const out = R.retrieveBlock({ text: "rasteriser" }, [f], [], { now: NOW });
		assert.match(out, /- Built a software rasteriser in C\+\+ \(shown 9 Nov, 2 chats\)/);
		assert.match(out, /newer wins; said is not shown/);
	});
});

describe("notes are labelled as possibly wrong where they enter context", () => {
	it("retrieveBlock, the writers and the claims rule carry the caveat", async () => {
		const R = await import("../src/core/learner-recall.ts");
		const out = R.retrieveBlock({ text: "paper" }, [], [{ chatId: "c1", at: new Date(NOW.getTime() - 86_400_000).toISOString(), title: "MB", kind: "teach", digest: "Asked about the paper hand-in, due Fri 13 Nov.", topics: [], upto: 3, runs: 1 }], { now: NOW });
		assert.ok(out.includes(R.NOTES_CAVEAT));
		const { EXTRACT_SYSTEM } = await import("../src/core/learner-memory-extract.ts");
		const { RECAP_SYSTEM } = await import("../src/core/summaries.ts");
		assert.ok(EXTRACT_SYSTEM.includes(R.NOTE_WRITER_RULE) && RECAP_SYSTEM.includes(R.NOTE_WRITER_RULE));
		const { effectivePromptSegments } = await import("../src/agent/prompt-segments.ts");
		for (const a of ["companion", "teacher", "prober"] as const) {
			const t = effectivePromptSegments(a, {}).map((s) => s.sourceText).join("\n");
			assert.match(t, /Earlier notes:/);
			assert.match(t, /Never take back what you did not say here/);
		}
	});
});
