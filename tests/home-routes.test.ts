import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { describe, it } from "node:test";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("/ opens Today; the graph stays reachable", () => {
	it("the root page redirects to /today", async () => {
		const { default: RootPage } = await import("../app/page.tsx");
		let caught: { digest?: string } | undefined;
		try { RootPage(); } catch (e) { caught = e as { digest?: string }; }
		assert.ok(caught, "root page must redirect");
		assert.match(String(caught.digest), /NEXT_REDIRECT;[a-z]+;\/today;/);
	});
	it("/graph renders the knowledge graph home (restored); Mod+G still jumps to Concepts, which links to /graph", async () => {
		const src = read("app/graph/page.tsx");
		assert.match(src, /<Home /);
		assert.doesNotMatch(src, /redirect\(/);
		assert.match(read("components/keyboard-shortcuts.tsx"), /case "jump-concepts":\s+handlersRef\.current\.router\.push\("\/concepts"\)/);
		assert.doesNotMatch(read("src/core/keyboard.ts"), /jump-graph/);
		assert.match(read("components/concept-map.tsx"), /data-testid="open-graph"/);
	});
	it("the sidebar nav has no Graph and no Teaching/Practice/Review mode entries (rule 30)", () => {
		const nav = read("components/sidebar.tsx");
		for (const id of ["open-graph", "new-session-practice", "new-folder", "open-review", "session-kind-filter", "kind-filter-"]) assert.ok(!nav.includes(id), id);
		assert.doesNotMatch(nav, /mode=(course|practice)/);
		assert.doesNotMatch(nav, /router\.push\("\/graph"\)/);
		for (const id of ["open-today", "open-concepts", "open-search", "open-profile", "new-course"]) assert.ok(nav.includes(`"${id}"`), id);
		assert.match(nav, /NewCourseDialog/);
		assert.doesNotMatch(nav, /new-course-input/, "no bare unlabelled input any more");
	});
});
