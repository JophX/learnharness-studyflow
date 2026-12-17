/** The general StudyFlow bridge: StudyFlow's own catalog decides, writes are undoable or say they are not, ranges are real, courses are created. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sfact-"));
const sf = await import("../src/server/studyflow.ts");
const act = await import("../src/server/studyflow-actions.ts");
const { ensureFolder, getFolder, updateFolderMeta } = await import("../src/store/folders.ts");
const { studyflowTools } = await import("../src/agent/tools/studyflow.ts");
const { workspaceTools } = await import("../src/agent/tools/workspace.ts");
const EXEC = "https://script.google.com/macros/s/AKfycbzTEST/exec";

type Call = { action: string; params: Record<string, string>; body?: Record<string, unknown>; method: string; key?: string };
let calls: Call[] = [];
let catalog: unknown[] | null = null;
let offline = false;
/** Whether the deployed StudyFlow lets this app delete (its deletes are admin-only over HTTP by default). */
let allowDelete = false;
const epoch = "1";
const reply = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
const A = (name: string, kind: string, params: string[], extra: object = {}) => ({ name, aliases: [], kind, gated: kind === "admin", params, ...extra });

describe("the StudyFlow bridge", () => {
	const realFetch = globalThis.fetch;
	before(() => {
		sf.saveStudyflowSettings({ execUrl: EXEC });
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const u = new URL(String(input));
			const sent = init?.body ? (JSON.parse(String(init.body)) as { action?: string; params?: Record<string, unknown>; key?: string }) : undefined;
			const action = u.searchParams.get("action") ?? sent?.action ?? "";
			const bp = sent?.params;
			calls.push({ action, params: Object.fromEntries(u.searchParams), ...(bp ? { body: bp } : {}), method: init?.method ?? "GET", ...(sent?.key ? { key: sent.key } : {}) });
			if (offline && action !== "describe_actions") throw new TypeError("fetch failed");
			switch (action) {
				case "describe_actions": return catalog ? reply({ ok: true, actions: catalog }) : reply({ status: "error", message: "Unknown action: describe_actions" });
				case "data_epoch": return reply({ ok: true, dataEpoch: epoch });
				case "get_progress": return reply({ status: "success", days: [] });
				case "move_block": return reply({ ok: true, status: "success", eventId: u.searchParams.get("eventId"), startMs: 2000, endMs: 3000, fromStartMs: 1000, fromEndMs: 1500, message: "Moved it." });
				case "edit_block": return reply({ ok: true, status: "success", eventId: "e1", before: { title: "Old", description: "d0" }, after: { title: u.searchParams.get("title"), description: "d0" }, message: "Edited." });
				case "log_focus_session": return reply({ status: "success", message: "Logged." });
				// A reply that leaves a time out (the sandbox mock's old edit_block shape): reporting it must never throw.
				case "note_block": return reply({ ok: true, status: "success", fromStartMs: 1000, fromEndMs: 1500, message: "Block edited." });
				case "create_event": return reply({ status: "success", eventId: "evt_new_1", taskId: null, title: u.searchParams.get("title") });
				case "add_task": return reply({ status: "success", taskId: "TASK_new_1", message: "Added." });
				case "delete_event": return allowDelete ? reply({ status: "success", eventId: bp?.eventId, deleted: true, message: "Removed it." }) : reply({ status: "forbidden", error: "Unauthorized" });
				case "delete_task": return !allowDelete ? reply({ status: "forbidden", error: "Unauthorized" }) : bp?.confirm === true ? reply({ status: "success", taskId: bp?.taskId, deleted: true, message: "Deleted it." }) : reply({ status: "preview", requiresConfirmation: true, message: "Send confirm: true." });
				case "reflect_session": return reply({ status: "success", message: "Ticked." });
				case "get_cockpit_state": return reply({ dayStream: [{ id: "b1", title: "Algorithms", course: "ALG", startMs: Number(u.searchParams.get("startDateMs")) + 3_600_000, endMs: Number(u.searchParams.get("startDateMs")) + 7_200_000, type: "study_block" }], openTasks: [], flightPlan: [] });
				case "passport_apply_patch": return bp?.dryRun === true ? reply({ status: "preview", extra: { diff: { removed: bp.remove ? ["x"] : [] } } }) : reply({ status: "success", message: "Applied." });
				case "update_course_policy": return reply({ status: "success" });
				case "rename_course": return reply({ status: "success", from: "Old", name: "New" });
				default: return reply({ status: "error", message: `Unknown action: ${action}` });
			}
		}) as typeof fetch;
	});
	after(() => { globalThis.fetch = realFetch; sf.saveStudyflowSettings({}); });

	it("without a described catalog only the known reads exist, and the tool says so", async () => {
		catalog = null; act.resetCatalog();
		assert.match(await act.studyflowBridge()!.catalog(), /did not describe its actions/);
		await assert.rejects(act.runAction("move_block", { eventId: "b1" }), /only reads are available/);
	});

	it("runs reads and writes by class, refuses admin and destructive, rejects secrets and unknown parameters", async () => {
		catalog = [A("get_progress", "read", ["days"]), A("move_block", "write", ["eventId", "startMs", "endMs"]), A("wipe_state", "admin", []), A("delete_task", "destructive", ["taskId"])];
		act.resetCatalog(); calls = [];
		assert.match(await act.runAction("get_progress", { days: 7 }), /success/);
		await assert.rejects(act.runAction("wipe_state", {}), /Not done/);
		await assert.rejects(act.runAction("delete_task", { taskId: "t" }), /Not done/);
		await assert.rejects(act.runAction("move_block", { eventId: "b1", key: "x" }), /does not take key/);
		await assert.rejects(act.runAction("move_block", { eventId: "b1", bogus: 1 }), /does not take bogus/);
		assert.ok(!calls.some((c) => c.action === "wipe_state" || c.action === "delete_task"));
	});

	it("a write says what changed, and studyflow_undo puts it back", async () => {
		catalog = [A("move_block", "write", ["eventId", "startMs", "endMs"])]; act.resetCatalog(); calls = [];
		const said = await act.runAction("move_block", { eventId: "b1", startMs: 2000, endMs: 3000 });
		assert.match(said, /Moved it\./); assert.match(said, /studyflow_undo/);
		assert.match(await act.undoLast(), /Undone/);
		const back = calls.filter((c) => c.action === "move_block").pop()!;
		assert.equal(back.params.startMs, "1000"); assert.equal(back.params.endMs, "1500"); assert.equal(back.params.eventId, "b1");
		assert.match(await act.undoLast(), /Nothing to undo/);
	});

	it("edit_block is undone with its before-image", async () => {
		catalog = [A("edit_block", "write", ["eventId", "title", "description"])]; act.resetCatalog(); calls = [];
		await act.runAction("edit_block", { eventId: "e1", title: "New" });
		await act.undoLast();
		const back = calls.filter((c) => c.action === "edit_block").pop()!;
		assert.equal(back.params.title, "Old"); assert.equal(back.params.description, "d0");
	});

	it("a write StudyFlow confirmed is never reported as failed, whatever its reply leaves out, and is sent once (F-C-01)", async () => {
		catalog = [A("note_block", "write", ["eventId", "description"])]; act.resetCatalog(); calls = [];
		const said = await act.runAction("note_block", { eventId: "e1", description: "Pick 3 papers" });
		assert.match(said, /Block edited\./);
		assert.doesNotMatch(said, /Invalid time value/);
		assert.equal(calls.filter((c) => c.action === "note_block").length, 1);
		// the inverse is not built from times the action does not take
		assert.match(said, /cannot be undone automatically/);
	});

	it("the assistant's own creations are undone through StudyFlow's delete, only from the undo log, and only where StudyFlow lets the app delete (F-C-02)", async () => {
		catalog = [A("create_event", "write", ["title", "startTime", "endTime"]), A("add_task", "write", ["title", "course", "due"]), A("delete_event", "destructive", ["eventId", "id"]), A("delete_task", "destructive", ["confirm", "id", "keepEvent", "taskId"])];
		act.resetCatalog(); calls = [];
		sf.saveStudyflowSettings({ execUrl: EXEC });
		const made = await act.runAction("create_event", { title: "Gym", startTime: "2026-11-13T07:30", endTime: "2026-11-13T08:30" });
		assert.match(made, /remove it in StudyFlow/);
		assert.doesNotMatch(made, /cannot be undone|owner key/);
		// StudyFlow keeps its deletes admin-only: said plainly, no key is ever sent, and the entry stays
		const refused = await act.undoLast();
		assert.match(refused, /does not let this app delete/); assert.doesNotMatch(refused, /key/i);
		assert.ok(calls.every((c) => c.key === undefined), "no request ever carries a key");
		allowDelete = true;
		assert.match(await act.undoLast(), /Undone/);
		const del = calls.filter((c) => c.action === "delete_event");
		assert.equal(del.length, 2); assert.equal(del[1]!.key, undefined); assert.equal(del[1]!.body?.eventId, "evt_new_1");
		// a task: delete_task with confirm, for exactly the id StudyFlow returned
		await act.runAction("add_task", { title: "Mail Ringdahl", course: "MB", due: "2026-11-13" });
		assert.match(await act.undoLast(), /Undone/);
		const dt = calls.filter((c) => c.action === "delete_task").pop()!;
		assert.equal(dt.body?.taskId, "TASK_new_1"); assert.equal(dt.body?.confirm, true);
		assert.doesNotMatch(await act.undoLast(), /Undone/, "nothing of these is left to undo");
		// the studyflow tool itself still refuses every delete
		await assert.rejects(act.runAction("delete_event", { eventId: "anything" }), /Not done/);
		allowDelete = false;
	});

	it("\"undo that\" is the newest change made in this chat, never an older one behind it; another only when named (F-F-04)", async () => {
		catalog = [A("create_event", "write", ["title", "startTime", "endTime"]), A("delete_event", "destructive", ["eventId", "id"]), A("reflect_session", "write", ["eventId", "reflection"]), A("move_block", "write", ["eventId", "startMs", "endMs"])];
		act.resetCatalog(); calls = [];
		sf.saveStudyflowSettings({ execUrl: EXEC });
		const other = act.studyflowBridge("chat-B")!, here = act.studyflowBridge("chat-A")!;
		await other.run("create_event", { title: "CG: lab prep", startTime: "2026-11-12T10:00", endTime: "2026-11-12T11:00" });
		// a tick here has no automatic undo: "undo that" names it, and the older creation is not touched
		await here.run("reflect_session", { eventId: "b9", reflection: "done" });
		const undo = await here.undo();
		assert.match(undo, /cannot be undone automatically/);
		assert.doesNotMatch(undo, /lab prep|undo list/);
		assert.equal(calls.filter((c) => c.action === "delete_event").length, 0);
		// an undoable change here is undone first, newest first
		await here.run("move_block", { eventId: "b7", startMs: 2000, endMs: 3000 });
		assert.match(await here.undo(), /Undone: Moved it/);
		// the learner names the other chat's change: that one is the target (a removal StudyFlow does not allow the app says so)
		assert.match(await here.undo("lab prep"), /Not undone \(Added "CG: lab prep"[^)]*\): StudyFlow does not let this app delete items/);
		// a chat with no changes of its own says so, and names nothing it would undo by itself
		assert.match(await act.studyflowBridge("chat-C")!.undo(), /no change to StudyFlow in this chat/);
		assert.match(await other.undo(), /does not let this app delete/, "the creating chat's own undo still reaches it");
	});

	it("a creation's removal is found from StudyFlow's catalog and the new id only", () => {
		const cat = { source: "studyflow" as const, at: 0, actions: [A("delete_event", "destructive", ["eventId"]), A("delete_task", "destructive", ["taskId", "confirm"])] as never };
		assert.deepEqual(act.removalOf(cat, { title: "x" }, { eventId: "e9", taskId: null }), { action: "delete_event", params: { eventId: "e9" } });
		assert.deepEqual(act.removalOf(cat, { title: "x" }, { eventId: "e9", taskId: "t9" }), { action: "delete_task", params: { taskId: "t9", confirm: true } });
		assert.equal(act.removalOf(cat, { taskId: "t1", completed: true }, { taskId: "t1" }), null, "an existing item the write named is not a creation");
	});

	it("a write with no inverse says it cannot be undone; an additive write is never sent twice", async () => {
		catalog = [A("log_focus_session", "write", ["minutes", "taskId"])]; act.resetCatalog(); calls = [];
		assert.match(await act.runAction("log_focus_session", { minutes: 30, taskId: "t1" }), /cannot be undone automatically/);
		await assert.rejects(act.runAction("log_focus_session", { minutes: 30, taskId: "t1" }), /twice/);
		assert.equal(calls.filter((c) => c.action === "log_focus_session").length, 1);
		await act.runAction("log_focus_session", { minutes: 20, taskId: "t1" });
	});

	it("an idempotent write that cannot reach StudyFlow waits in the outbox, once", async () => {
		catalog = [A("reflect_session", "write", ["eventId", "reflection"])]; act.resetCatalog(); offline = true;
		assert.match(await act.runAction("reflect_session", { eventId: "b1", reflection: "done" }), /waiting/);
		await act.runAction("reflect_session", { eventId: "b1", reflection: "done" });
		offline = false;
		assert.equal(sf.outboxItems().filter((o) => o.action === "reflect_session").length, 1);
		await sf.flushOutbox();
		assert.equal(sf.outboxItems().length, 0);
	});

	it("a whole-item write is previewed and refused when it would remove anything; without a preview it is refused by class", async () => {
		catalog = [A("passport_apply_patch", "write", ["courseId", "remove", "dryRun"], { replaces: true, dryRun: true }), A("save_container", "write", ["id"], { replaces: true, dryRun: false })];
		act.resetCatalog(); calls = [];
		await assert.rejects(act.runAction("passport_apply_patch", { courseId: "C", remove: "yes" }), /remove 1 part/);
		assert.deepEqual(calls.filter((c) => c.action === "passport_apply_patch").map((c) => c.body?.dryRun), [true]);
		calls = [];
		assert.match(await act.runAction("passport_apply_patch", { courseId: "C" }), /Applied/);
		assert.deepEqual(calls.filter((c) => c.action === "passport_apply_patch").map((c) => c.body?.dryRun), [true, false]);
		await assert.rejects(act.runAction("save_container", { id: "x" }), /no preview/);
	});

	it("a replan or a settings change is refused even when StudyFlow's class calls it a write (relay registry exclusions)", async () => {
		catalog = [A("rebalance", "write", []), A("update_system_settings", "write", ["settings"]), A("integrity_scan", "read", []), A("update_task", "write", ["taskId", "completed"])];
		act.resetCatalog(); calls = [];
		await assert.rejects(act.runAction("rebalance", {}), /Replans stay in StudyFlow/);
		await assert.rejects(act.runAction("update_system_settings", { settings: "{}" }), /settings stay in StudyFlow/);
		await assert.rejects(act.runAction("integrity_scan", {}), /diagnostic/);
		assert.equal(calls.filter((c) => ["rebalance", "update_system_settings", "integrity_scan"].includes(c.action)).length, 0, "nothing was sent");
		const text = act.catalogText(await act.loadCatalog());
		assert.doesNotMatch(text, /rebalance|update_system_settings|integrity_scan/);
		assert.match(text, /update_task/);
	});

	it("the tools are exactly studyflow, studyflow_actions and studyflow_undo", () => {
		assert.deepEqual(Object.keys(studyflowTools(act.studyflowBridge()!)).sort(), ["studyflow", "studyflow_actions", "studyflow_undo"]);
	});

	it("any range is read from StudyFlow with startDateMs/endDateMs and cached per range", async () => {
		calls = []; sf.dropStudyflowCaches();
		const from = Date.parse("2026-11-02T00:00:00"), to = Date.parse("2026-11-09T00:00:00");
		const a = await sf.studyflowRangeFor(from, to);
		assert.equal(a.blocks.length, 1);
		await sf.studyflowRangeFor(from, to);
		const reads = calls.filter((c) => c.action === "get_cockpit_state");
		assert.equal(reads.length, 1);
		assert.equal(reads[0]!.params.startDateMs, String(from)); assert.equal(reads[0]!.params.endDateMs, String(to));
	});

	it("the epoch check remembers the first look and does not ask again within 25 s", async () => {
		calls = [];
		assert.equal(await sf.checkStudyflowEpoch(), false);
		assert.equal(await sf.checkStudyflowEpoch(), false);
		assert.equal(calls.filter((c) => c.action === "data_epoch").length, 1);
	});

	it("a course made here is created in StudyFlow and the folder is tied to it", async () => {
		const slug = ensureFolder("Distributed Systems"); calls = [];
		const r = await sf.ensureStudyflowCourse(slug);
		assert.equal(r.created, true);
		assert.equal(calls[0]!.action, "update_course_policy");
		assert.equal(getFolder(slug)?.studyflowCode, r.code);
		calls = [];
		assert.equal((await sf.ensureStudyflowCourse(slug)).created, false);
		assert.equal(calls.length, 0);
	});

	it("renaming a linked course goes through StudyFlow with no key", async () => {
		const slug = ensureFolder("Rename Me");
		updateFolderMeta(slug, { studyflowCourse: "RM", studyflowCode: "RM" });
		sf.saveStudyflowSettings({ execUrl: EXEC });
		calls = [];
		const r = await sf.renameStudyflowCourse("RM", "New");
		assert.equal(r.to, "New");
		const c = calls.find((x) => x.action === "rename_course")!;
		assert.equal(c.method, "POST"); assert.equal(c.key, undefined);
		void workspaceTools;
	});

	it("a linked course keeps StudyFlow's name until StudyFlow confirms the rename; meanwhile the wait is shown, never a second name (F-C-11)", async () => {
		const slug = ensureFolder("MB");
		updateFolderMeta(slug, { studyflowCourse: "MB", studyflowCode: "MB" });
		const tool = workspaceTools({ renameCourse: act.studyflowWiring().renameCourse })["workspace"]!;
		offline = true; // StudyFlow does not answer
		const said = JSON.stringify((await tool.execute("w1", { action: "rename_folder", folder: "MB", title: "MR" } as never)).content);
		offline = false;
		assert.match(said, /Rename to MR waits for StudyFlow/); assert.doesNotMatch(said, /owner key/);
		const f = getFolder(slug)!;
		assert.equal(f.title, "MB", "the local title stays StudyFlow's");
		assert.equal(f.pendingRename?.to, "MR");
		// The guard: a linked course's title differs from StudyFlow's name only with a visible pending rename.
		const { courseState } = await import("../src/server/course-facts.ts");
		const view = (await courseState(slug))!.view;
		assert.match(view.factsLine ?? "", /Rename to MR waits for StudyFlow/);
		// StudyFlow confirms (its rename list): the folder follows and the marker goes.
		sf.applyCourseRenames([{ courseCode: "MB", from: "MB", to: "MR", atMs: Date.now() }]);
		const after = getFolder(slug)!;
		assert.equal(after.title, "MR"); assert.equal(after.pendingRename, undefined);
		for (const x of [after]) if (x.studyflowCourse) assert.ok(x.pendingRename || x.title.toUpperCase() === x.studyflowCourse.toUpperCase());
	});
});
