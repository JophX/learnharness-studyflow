/** StudyFlow's address in Settings: shown, https Apps Script only. Waiting updates name their course. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sfaddr-"));
process.env.LH_DATA_DIR = dataDir;
const sf = await import("../src/server/studyflow.ts");
const route = await import("../app/api/studyflow/address/route.ts");
const { pendingUpdates } = await import("../src/server/studyflow-pump.ts");
const A = "https://script.google.com/macros/s/AKfycbzONE/exec";
const B = "https://script.google.com/macros/s/AKfycbzTWO/exec";
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

describe("the StudyFlow address", () => {
	it("is saved, shown and validated", async () => {
		assert.deepEqual(await (route.GET() as Response).json(), { execUrl: "" });
		const put = (v: unknown) => route.PUT(new Request("http://x", { method: "PUT", body: JSON.stringify({ execUrl: v }) }));
		assert.equal((await put(A)).status, 200);
		assert.equal((await put(` ${B} `)).status, 200);
		assert.deepEqual(await (route.GET() as Response).json(), { execUrl: B });
		for (const bad of ["", "not a url", "http://script.google.com/macros/s/x/exec", "http://127.0.0.1:3999/exec", "https://example.com/macros/s/x/exec", "https://script.google.com/macros/s/x/dev", 5]) {
			assert.equal((await put(bad)).status, 400, String(bad));
		}
		assert.deepEqual(await (route.GET() as Response).json(), { execUrl: B }, "a refused address changes nothing");
	});

	it("a waiting update names its course (its own, or its group's), so only that course's page shows it", () => {
		sf.enqueueOutbox({ id: "s1-log", action: "log_focus_session", params: { minutes: 5, course: "CG" }, label: "5 min on CG", group: "s1" });
		sf.enqueueOutbox({ id: "s1-tick", action: "reflect_session", params: { sessionId: "b" }, label: "CG: done", group: "s1" });
		sf.enqueueOutbox({ id: "x1", action: "add_exam", params: {}, label: "An exam date" });
		const w = pendingUpdates().waiting;
		assert.equal(w.find((x) => x.id === "s1-log")!.course, "CG");
		assert.equal(w.find((x) => x.id === "s1-tick")!.course, "CG");
		assert.equal(w.find((x) => x.id === "x1")!.course, undefined);
	});
});
