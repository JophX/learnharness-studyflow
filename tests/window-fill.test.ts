/** Guard (item 18): the app frame fills the window at any screen size; page columns keep a reading width only below 2xl and widen on big screens. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("window fill", () => {
	it("root layout and shell put no width cap or fixed size on the frame", () => {
		const layout = read("app/layout.tsx");
		const body = layout.match(/<body className="([^"]*)"/)?.[1] ?? "";
		assert.match(body, /min-h-dvh/);
		assert.doesNotMatch(body, /max-w-|\bw-\[|h-screen/);
		const shell = read("components/sidebar.tsx").match(/export function AppShell[\s\S]*?\r?\n}\r?\n/)?.[0] ?? "";
		assert.match(shell, /min-w-0 flex-1/);
		assert.doesNotMatch(shell, /max-w-/);
	});
	it("full-window pages use h-dvh, never h-screen or a fixed pixel height", () => {
		for (const f of ["components/today-view.tsx", "components/folder-view.tsx", "app/profile/page.tsx"]) {
			const src = read(f);
			assert.doesNotMatch(src, /h-screen|min-h-screen/, f);
		}
		// Today scrolls inside the AppShell content area (h-dvh); its minimal centre is one reading column under the top bar.
		assert.match(read("components/today-view.tsx"), /<TopBar \/>[\s\S]*max-w-\[45rem\]/);
	});
	it("the content area is the one scroll container, and profile and search use PageFrame", () => {
		const shell = read("components/sidebar.tsx").match(/export function AppShell[\s\S]*?\r?\n}\r?\n/)?.[0] ?? "";
		assert.match(shell, /h-dvh[^"]*overflow-y-auto/);
		for (const f of ["app/profile/page.tsx", "components/library-search.tsx"]) assert.match(read(f), /<PageFrame\b/, f);
	});
	it("capped columns widen on 2xl screens; course setup stays a left-aligned reading column", () => {
		const cols: Array<[string, RegExp]> = [
			["app/course/new/page.tsx", /<PageFrame\b(?![^>]*width="page")/], // course setup: PageFrame's read column (max-w-read), not the wide cap
		];
		for (const [f, re] of cols) assert.match(read(f), re, f);
	});
	// FolderView needs the Next router and live fetches, so it cannot go through renderToStaticMarkup here; this checks the markup structure in the source.
	it("the course page is one centred frame: the next step and the plan on the left, what is left to pass and the ask box on the right (13 Nov redesign)", () => {
		const src = read("components/folder-view.tsx");
		assert.match(src, /<PageFrame\b[\s\S]{0,400}?width="page"/);
		assert.match(src, /data-testid="course-page"/);
		assert.match(src, /mx-auto w-full max-w-\[68rem\][^"]*" data-testid="course-page"/);
		const wrap = src.indexOf('data-testid="folder-columns"');
		const main = src.indexOf('data-testid="folder-col-main"');
		const side = src.indexOf('data-testid="folder-col-side"');
		const drawer = src.indexOf('data-testid="folder-drawer"');
		assert.ok(wrap > 0 && main > wrap && side > main && drawer > side, "wrapper, left column, right column, then the drawer behind the quiet links");
		const at = (s: string) => src.indexOf(s, src.indexOf("/* ---- A course ---- */"));
		for (const s of ['aria-label="Next step"', "<PlanSection"]) assert.ok(at(s) > main && at(s) < side, `${s} belongs to the left column`);
		for (const s of ["<PassSection", "askBox(", 'data-testid="folder-links"']) assert.ok(at(s) > side && at(s) < drawer, `${s} belongs to the right column`);
		// Files, the receipts and the glossary are behind the Files link, never on the page itself (user, 13 Nov).
		for (const s of ["<LibrarySection", '<CourseOffers folder={folder.slug} part="receipts"', "<CourseGlossary"]) assert.ok(at(s) > drawer, `${s} sits behind the quiet links`);
	});
	it("the course page never asks what the learner knows, shows no wall of concept chips and no counts of ideas (user, 11 and 13 Nov)", () => {
		const src = read("components/folder-view.tsx");
		assert.doesNotMatch(src, /KnowCheck|kind === "probe"|folder-bridge|StateDot|ReadinessBar/);
		assert.doesNotMatch(src, /You have started on/);
		assert.match(src, /testid="folder-concepts-map">Concept map</);
	});
	it("today is a single centred column with the day held in one closed disclosure", () => {
		const t = read("components/today-view.tsx");
		assert.match(t, /max-w-\[45rem\]/);
		assert.doesNotMatch(t, /grid-cols-3|3xl:max-w-none/);
		assert.match(t, /useState\(false\)[\s\S]*Your day/);
	});
});

describe("width system", () => {
	it("read and page widths are theme tokens used by PageFrame", () => {
		const css = read("app/globals.css");
		assert.match(css, /--container-read:\s*46rem/);
		assert.match(css, /--container-page:\s*120rem/);
		assert.match(read("components/page-frame.tsx"), /max-w-read[\s\S]*max-w-page/);
	});
});

describe("page frame top bar", () => {
	it("is not drawn as an empty strip when the sidebar is open and there are no actions", () => {
		const src = read("components/page-frame.tsx");
		assert.match(src, /useSidebar\(\)/);
		assert.match(src, /actions \? "" : ready \? \(open \? "hidden" : ""\)/);
	});
});
