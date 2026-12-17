/**
 * The port to StudyFlow speaks its real shapes (S01 doPost body {action, params}; S02 item `ref`):
 * get_passports -> passport_create (no passport yet) or passport_apply_patch passport_refine (a passport exists),
 * dry runs answer status "preview", and node ids are read back from get_passports by ref.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sf-port-"));
const sf = await import("../src/server/studyflow.ts");

type Node = { id: string; name: string; ref?: string; children: Node[] };
function fakeStudyflow(initial: Node | null) {
	const calls: { action: string; params: Record<string, any> }[] = [];
	let root = initial;
	let seq = 0;
	const kids = (specs: any[]): Node[] => specs.map((s) => ({ id: `n${++seq}`, name: s.name, ...(s.ref ? { ref: s.ref } : {}), children: [] }));
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			const { action, params } = JSON.parse(body);
			calls.push({ action, params });
			const out = (o: object) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
			if (action === "get_passports") return out({ status: "success", passports: root ? [{ courseId: params.courseId, passport: root }] : [] });
			if (action === "passport_create") {
				if (root) return out({ status: "error", message: "already has a passport" });
				if (params.dryRun) return out({ status: "preview", dryRun: true, message: `PREVIEW, nothing was saved. ${params.requirements.length} requirement(s) would be created.`, extra: { notes: ["a note"] } });
				root = { id: params.courseId, name: params.courseId, children: kids(params.requirements) };
				return out({ status: "success", courseId: params.courseId, changed: true });
			}
			if (action === "passport_apply_patch" && params.patch.type === "passport_update") {
				// StudyFlow's applyUpdate: parts left out of the tree are removed; and applyRefine refuses an AI blueprint
				const have = new Set(root!.children.map((c) => c.id));
				const sent = new Set(params.patch.tree.children.filter((c: any) => c.id).map((c: any) => c.id));
				const removed = [...have].filter((i) => !sent.has(i));
				if (params.dryRun) return out({ status: "preview", dryRun: true, message: "PREVIEW, nothing was saved.", extra: { diff: { removed: removed.map((id) => ({ id })) } } });
				root!.children.push(...kids(params.patch.tree.children.filter((c: any) => !c.id)));
				return out({ status: "success", changed: true });
			}
			if (action === "passport_apply_patch") {
				if ((root!.children as any[]).some((c) => c.origin === "ai")) return out({ status: "error", message: "already has an AI blueprint" });
				assert.equal(params.patch.type, "passport_refine");
				assert.equal(params.patch.parentNodeId, root!.id);
				if (params.dryRun) return out({ status: "preview", dryRun: true, message: "PREVIEW, nothing was saved." });
				root!.children.push(...kids(params.patch.children));
				return out({ status: "success", changed: true });
			}
			out({ status: "error", message: `unknown ${action}` });
		});
	});
	return new Promise<{ calls: typeof calls; url: string; close: () => Promise<void> }>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve({ calls, url: `http://127.0.0.1:${(server.address() as any).port}/exec`, close: () => new Promise((r) => server.close(() => r())) })));
}

const patch = {
	course: "linear-algebra", courseId: "LA1", title: "Linear algebra",
	items: [
		{ ref: "hx:linear-algebra:m1", name: "Vectors", kind: "module" as const, hours: 4, due: "2026-11-20" },
		{ ref: "hx:linear-algebra:m2", name: "Matrices", kind: "module" as const, hours: 6, after: ["hx:linear-algebra:m1"] },
	],
};

describe("studyflowPort", () => {
	it("a course with no passport: dry run is a passport_create preview, apply creates and reads node ids back by ref", async () => {
		const sfw = await fakeStudyflow(null);
		try {
			sf.saveStudyflowSettings({ execUrl: sfw.url });
			const port = sf.studyflowPort();
			const dry = await port.dryRun(patch);
			assert.equal(dry.ok, true);
			assert.match(dry.summary, /2 requirement/);
			assert.deepEqual(dry.warnings, ["a note"]);
			const create = sfw.calls.find((c) => c.action === "passport_create")!;
			assert.equal(create.params.courseId, "LA1");
			assert.equal(create.params.dryRun, true);
			assert.deepEqual(create.params.requirements.map((r: any) => r.ref), patch.items.map((i) => i.ref));
			const m2 = create.params.requirements.find((r: any) => r.ref.endsWith(":m2"));
			assert.deepEqual(m2.after, ["Vectors"], "`after` carries sibling names, as StudyFlow reads them");
			assert.equal(m2.hours, 6);
			const m1 = create.params.requirements[0];
			assert.equal(m1.due, "2026-11-20");
			assert.equal(m1.dueFrom, undefined, "no document quotes are sent");
			assert.equal(m1.kind, undefined, "no invented kind");
			const res = await port.apply(patch, "key");
			assert.equal(res.courseId, "LA1");
			assert.deepEqual(res.nodes.map((n) => n.ref), patch.items.map((i) => i.ref));
			assert.ok(res.nodes.every((n) => /^n\d+$/.test(n.nodeId)));
		} finally { await sfw.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("a passport that exists: refine under the root with only the refs it lacks, so a second apply writes nothing", async () => {
		const sfw = await fakeStudyflow({ id: "LA1", name: "LA1", children: [{ id: "x1", name: "Old", ref: "hx:linear-algebra:m1", children: [] }] });
		try {
			sf.saveStudyflowSettings({ execUrl: sfw.url });
			const port = sf.studyflowPort();
			const res = await port.apply(patch, "key");
			const refine = sfw.calls.find((c) => c.action === "passport_apply_patch")!;
			assert.deepEqual(refine.params.patch.children.map((c: any) => c.ref), ["hx:linear-algebra:m2"]);
			assert.equal(refine.params.dryRun, false);
			assert.equal(res.nodes.find((n) => n.ref.endsWith(":m1"))!.nodeId, "x1", "an existing ref keeps its node");
			const writes = sfw.calls.filter((c) => c.action === "passport_apply_patch").length;
			await port.apply(patch, "key");
			assert.equal(sfw.calls.filter((c) => c.action === "passport_apply_patch").length, writes, "nothing new, nothing sent");
		} finally { await sfw.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("a passport with an AI blueprint: passport_update keeps every existing part by id and adds only the new ones (never refine)", async () => {
		const old = { id: "x1", name: "Old", ref: "hx:linear-algebra:m1", origin: "ingest", children: [] } as unknown as Node;
		const sfw = await fakeStudyflow({ id: "LA1", name: "LA1", children: [old] });
		try {
			sf.saveStudyflowSettings({ execUrl: sfw.url });
			const port = sf.studyflowPort();
			const dry = await port.dryRun(patch);
			assert.equal(dry.ok, true);
			const upd = sfw.calls.find((c) => c.action === "passport_apply_patch")!;
			assert.equal(upd.params.patch.type, "passport_update");
			assert.equal(upd.params.patch.nodeId, "LA1");
			assert.equal(upd.params.dryRun, true);
			assert.deepEqual(upd.params.patch.tree.children.map((c: any) => c.id ?? c.ref), ["x1", "hx:linear-algebra:m2"]);
			assert.ok(!sfw.calls.some((c) => c.params.patch?.type === "passport_refine"));
			const res = await port.apply(patch, "key");
			assert.equal(res.nodes.find((n) => n.ref.endsWith(":m1"))!.nodeId, "x1");
		} finally { await sfw.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("a patch with no StudyFlow course id is refused in words", async () => {
		const { courseId: _c, ...noId } = patch;
		await assert.rejects(() => sf.studyflowPort().dryRun(noId as never), /course/i);
	});
});

describe("the planner role", () => {
	it("the course plan runs on the planner session role (M07), not the teacher's", async () => {
		const { settingsStore } = await import("../src/store/settings.ts");
		const { engineForSession } = await import("../src/server/chat-handler.ts");
		settingsStore.writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } }, agent: { sessionRoles: { planner: { model: { provider: "openrouter", id: "anthropic/claude-opus-5.5" } } } } });
		assert.equal(engineForSession("planner")!.model.id, "anthropic/claude-opus-5.5");
		assert.equal(engineForSession("teacher")!.model.id, "z-ai/glm-5.3-flash");
		const src = fs.readFileSync(new URL("../src/server/course-setup/plan.ts", import.meta.url), "utf8");
		assert.match(src, /engineForSession\("planner"[,)]/);
	});
});

describe("course codes from StudyFlow's course rows", () => {
	it("stamps studyflowCode on a folder matched by name; leaves tied folders and string rows alone", async () => {
		const { ensureFolder, updateFolderMeta, getFolder } = await import("../src/store/folders.ts");
		const a = ensureFolder("Linear Algebra"); updateFolderMeta(a, { studyflowCourse: "Linear Algebra" });
		const b = ensureFolder("Tied"); updateFolderMeta(b, { studyflowCourse: "Tied", studyflowCode: "KEEP1" });
		assert.deepEqual(sf.stampCourseCodes(["Linear Algebra", { name: "Tied", code: "OTHER" }, { name: "Linear Algebra", code: "SF1624" }]), [a]);
		assert.equal(getFolder(a)!.studyflowCode, "SF1624");
		assert.equal(getFolder(b)!.studyflowCode, "KEEP1");
		const c = ensureFolder("Graphics");
		assert.deepEqual(sf.stampCourseCodes([{ title: "Graphics", courseCode: "DD2258" }]), [c], "another field name for the code");
		assert.equal(getFolder(c)!.studyflowCode, "DD2258");
	});
	it("reading the courses stamps the folders, so the port finds its course", async () => {
		const { ensureFolder, updateFolderMeta, getFolder } = await import("../src/store/folders.ts");
		const { startMock } = await import("../scripts/mock-studyflow.mjs");
		const f = ensureFolder("Robotics"); updateFolderMeta(f, { studyflowCourse: "Robotics" });
		const mock = await startMock(0, { courseRows: [{ name: "Robotics", code: "MOBROB" }] });
		try {
			sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${mock.port}/exec` });
			await sf.studyflowToday(true);
			assert.equal(getFolder(f)!.studyflowCode, "MOBROB");
		} finally { await mock.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("the refusal says what to do", async () => {
		const { courseId: _c, ...noId } = patch;
		await assert.rejects(() => sf.studyflowPort().dryRun(noId as never), /Open Today.*try again/s);
	});
});

describe("codes from both StudyFlow reads", () => {
	it("get_courses courseRows and the cockpit containers each stamp their folder", async () => {
		const { ensureFolder, updateFolderMeta, getFolder } = await import("../src/store/folders.ts");
		const { startMock } = await import("../scripts/mock-studyflow.mjs");
		const a = ensureFolder("Rows Course"); updateFolderMeta(a, { studyflowCourse: "Rows Course" });
		const b = ensureFolder("MB"); updateFolderMeta(b, { studyflowCourse: "MB" });
		const mock = await startMock(0, { courseRows: [{ code: "ROWS1", name: "Rows Course" }], containers: [{ courseCode: "MB", displayName: "MB" }] });
		try {
			sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${mock.port}/exec` });
			await sf.studyflowToday(true);
			assert.equal(getFolder(a)!.studyflowCode, "ROWS1");
			assert.equal(getFolder(b)!.studyflowCode, "MB");
		} finally { await mock.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("containers alone (the old StudyFlow) are enough", async () => {
		const { ensureFolder, updateFolderMeta, getFolder } = await import("../src/store/folders.ts");
		const { startMock } = await import("../scripts/mock-studyflow.mjs");
		const c = ensureFolder("Mobile Robotics"); updateFolderMeta(c, { studyflowCourse: "Mobile Robotics" });
		const mock = await startMock(0, { containers: [{ courseCode: "MOBROB", displayName: "Mobile Robotics" }] });
		try {
			sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${mock.port}/exec` });
			await sf.studyflowToday(true);
			assert.equal(getFolder(c)!.studyflowCode, "MOBROB");
		} finally { await mock.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
});

describe("parts linked to a passport that StudyFlow already holds", () => {
	const held = () => ({ id: "LA1", name: "LA1", children: [{ id: "exam", name: "Written exam", origin: "ingest", children: [{ id: "p1", name: "Study vectors", origin: "ai", state: "done", estimate: { hours: 6 }, children: [] }, { id: "p2", name: "Study matrices", origin: "ai", state: "not_started", children: [] }] }] }) as unknown as Node;
	it("parts() is a pure read: only get_passports is called", async () => {
		const sfw = await fakeStudyflow(held());
		try {
			sf.saveStudyflowSettings({ execUrl: sfw.url });
			const parts = await sf.studyflowPort().parts!("LA1");
			assert.deepEqual(parts!.map((p) => [p.id, p.done, p.hours]), [["p1", true, 6], ["p2", false, undefined]]);
			assert.deepEqual(sfw.calls.map((c) => c.action), ["get_passports"]);
		} finally { await sfw.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("a course with no passport has no parts (null); a patch of links only writes nothing", async () => {
		const sfw = await fakeStudyflow(null);
		try {
			sf.saveStudyflowSettings({ execUrl: sfw.url });
			assert.equal(await sf.studyflowPort().parts!("LA1"), null);
			const linksOnly = { course: "la", courseId: "LA1", title: "t", items: [], links: [{ ref: "hx:la:m1", partId: "p1", name: "Study vectors", done: true }] };
			const port = sf.studyflowPort();
			assert.equal((await port.dryRun(linksOnly)).ok, true);
			assert.deepEqual(await port.apply(linksOnly, "k"), { courseId: "LA1", nodes: [] });
			assert.deepEqual(sfw.calls.map((c) => c.action), ["get_passports"], "no write, no dry run");
		} finally { await sfw.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("mixed: passport_update keeps both existing parts by id and adds only the unmatched module", async () => {
		const sfw = await fakeStudyflow(held());
		try {
			sf.saveStudyflowSettings({ execUrl: sfw.url });
			const mixed = { course: "la", courseId: "LA1", title: "t", items: [{ ref: "hx:la:m2", name: "Matrices", kind: "module" as const, hours: 3 }], links: [{ ref: "hx:la:m1", partId: "p1", name: "Study vectors", done: true }] };
			const port = sf.studyflowPort();
			assert.equal((await port.dryRun(mixed)).ok, true);
			const res = await port.apply(mixed, "k");
			const upd = sfw.calls.filter((c) => c.action === "passport_apply_patch");
			assert.equal(upd.length, 2);
			assert.ok(upd.every((c) => c.params.patch.type === "passport_update"));
			assert.deepEqual(upd[1]!.params.patch.tree.children.map((c: any) => c.id ?? c.ref), ["exam", "hx:la:m2"]);
			assert.deepEqual(res.nodes.map((n) => n.ref), ["hx:la:m2"], "the linked module has no node of ours");
		} finally { await sfw.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
});
