// 8 Nov 2026: the learner asked in a lesson to rename "MB" to "MR" and the teacher said it had no tool and did not know
// whether the app could. The assistant changes the workspace itself, and a renamed folder must stay ONE folder
// everywhere a title names it (filing, marking, course writes), never a second empty one.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-workspace-"));
process.env.LH_DATA_DIR = DATA;
const { ensureFolder, listFolders, slugForTitle } = await import("../src/store/folders.ts");
const { workspaceTools } = await import("../src/agent/tools/workspace.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { workspaceContextFor } = await import("../src/server/companion.ts");

const run = async (args: Record<string, unknown>, opts?: Parameters<typeof workspaceTools>[0]) => {
	const r = await workspaceTools(opts).workspace!.execute("t1", args as never);
	return (r.content[0] as { text: string }).text;
};

describe("the workspace tool", () => {
	it("renames a folder, keeps its slug, and every later title lookup finds the same folder", async () => {
		const slug = ensureFolder("MB");
		assert.match(await run({ action: "rename_folder", folder: "MB", title: "MR" }), /"MB" is now called "MR"/);
		assert.deepEqual(listFolders().map((f) => [f.slug, f.title]), [[slug, "MR"]]);
		assert.equal(slugForTitle("MR"), slug);
		assert.equal(slugForTitle("mr"), slug);
		assert.equal(ensureFolder("MR"), slug, "filing into the new name never makes a second folder");
		assert.equal(listFolders().length, 1);
	});

	it("refuses a name another folder has, and names the folders when the old name is unknown", async () => {
		ensureFolder("CG");
		assert.match(await run({ action: "rename_folder", folder: "MR", title: "cg" }), /already exists/);
		assert.match(await run({ action: "rename_folder", folder: "Nope", title: "X" }), /No folder called "Nope". Folders: .*MR/);
	});

	it("a course linked to StudyFlow is not renamed here: StudyFlow owns its name, and the tool says so", async () => {
		const { updateFolderMeta } = await import("../src/store/folders.ts");
		const slug = ensureFolder("MB2");
		updateFolderMeta(slug, { studyflowCourse: "MB2" });
		assert.match(await run({ action: "rename_folder", folder: "MB2", title: "MR2" }), /StudyFlow owns its name/);
		assert.ok(listFolders().some((f) => f.title === "MB2"));
	});

	it("renames this session when the session can be renamed, and says where to do it otherwise", async () => {
		let named = "";
		assert.match(await run({ action: "rename_session", title: "Mobile robotics week" }, { renameSession: (t) => { named = t; } }), /now called "Mobile robotics week"/);
		assert.equal(named, "Mobile robotics week");
		await assert.rejects(run({ action: "rename_session", title: "X" }), /sidebar/);
	});

	it("puts the workspace in the context: this session, every folder with its kind and session count, recent sessions", () => {
		const chat = chatStore.createChat("man, i missed the whole week");
		chatStore.setFolder(chat.id, slugForTitle("MR"));
		const text = workspaceContextFor(chat.id);
		assert.match(text, /This session: "man, i missed the whole week", in "MR"/);
		assert.match(text, /MR \(folder, 1 sessions\)/);
		assert.match(text, /CG \(folder, 0 sessions\)/);
	});
});
