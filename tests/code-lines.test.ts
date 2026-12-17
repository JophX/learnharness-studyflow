/** Slide code keeps its lines and loses the slide's line numbers; ordinary numbered text is left alone. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { codeSegments, fenceNumberedCode } from "../src/core/code-lines.ts";

const SLIDE = `# ▶ All OpenGL functions operates on the currently active context

1 // Application code

2

3 // Make context A active

4 glfwMakeContextCurrent(windowA);

5 glClearColor(1,0,0,1); // Affects context A only

6

7 // Switch to context B

8 glfwMakeContextCurrent(windowB);

9 glClearColor(0,1,0,1); // Affects context B only`;

describe("slide code", () => {
	it("one fenced block, lines kept, numbers gone", () => {
		const out = fenceNumberedCode(SLIDE);
		const seg = codeSegments(out);
		const code = seg.find((s) => s.code)!;
		assert.equal(code.text.split("\n").length, 9);
		assert.equal(code.text.split("\n")[0], "// Application code");
		assert.equal(code.text.split("\n")[1], "");
		assert.equal(code.text.split("\n")[3], "glfwMakeContextCurrent(windowA);");
		assert.ok(!/^\d/m.test(code.text));
		assert.match(seg[0]!.text, /currently active context/);
	});
	it("is idempotent", () => {
		const once = fenceNumberedCode(SLIDE);
		assert.equal(fenceNumberedCode(once), once);
	});
	it("a numbered list of words is not code", () => {
		const list = "1 Introduction\n\n2 Methods\n\n3 Results";
		assert.equal(fenceNumberedCode(list), list);
	});
	it("the real library slide page", () => {
		const f = "data/library/text/0f95ce82fdc0.json";
		if (!fs.existsSync(f)) return;
		const sections = (JSON.parse(fs.readFileSync(f, "utf8")) as { sections: { text: string }[] }).sections;
		const fenced = sections.map((s) => fenceNumberedCode(s.text)).filter((t) => t.includes("```"));
		assert.ok(fenced.length >= 2);
		for (const t of fenced) assert.ok(!/^\d+ (\/\/|gl)/m.test(codeSegments(t).filter((s) => !s.code).map((s) => s.text).join("\n")));
	});
});

describe("the stored document", () => {
	it("the reader and the tutor's text file both get the repaired code, once", async () => {
		const os = await import("node:os");
		const path = await import("node:path");
		const data = fs.mkdtempSync(path.join(os.tmpdir(), "lh-code-"));
		process.env.LH_DATA_DIR = data;
		try {
			const lib = await import("../src/store/library.ts");
			const dir = path.join(data, "library");
			fs.mkdirSync(path.join(dir, "text"), { recursive: true });
			const id = "abc123abc123";
			fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ version: 1, docs: [{ id, folder: "cg", title: "Slides", kind: "pdf", ext: "pdf", fileName: "s.pdf", lang: "en", sections: 1, words: 10, addedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" }] }));
			fs.writeFileSync(path.join(dir, "text", `${id}.json`), JSON.stringify({ sections: [{ id: "s7", title: "Contexts", page: 7, text: SLIDE }] }));
			const got = lib.docSections(id);
			assert.ok(got[0]!.text.includes("```"));
			const md = fs.readFileSync(lib.docTextPath(id), "utf8");
			assert.ok(md.includes("glfwMakeContextCurrent(windowA);") && !/^4 glfw/m.test(md));
		} finally { fs.rmSync(data, { recursive: true, force: true }); }
	});
});
