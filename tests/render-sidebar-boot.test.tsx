/** The sidebar has its final width in the server HTML: CSS and a pre-paint attribute decide, no client effect. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { asideWidthClass, SidebarProvider, SidebarToggle, SIDEBAR_BOOT_SCRIPT } from "../components/sidebar.tsx";

describe("sidebar first paint", () => {
	it("desktop aside is open-width in the server render, closed only via the boot attribute", () => {
		const c = asideWidthClass(false, false);
		assert.match(c, /(^| )w-72( |$)/);
		assert.match(c, /in-\[html\[data-sidebar=closed\]\]:w-0/);
		assert.equal(asideWidthClass(true, true), "w-72");
		assert.equal(asideWidthClass(true, false), "w-0");
	});
	it("boot script marks html closed for a phone or a stored collapse", () => {
		assert.match(SIDEBAR_BOOT_SCRIPT, /innerWidth<768/);
		assert.match(SIDEBAR_BOOT_SCRIPT, /lh:sidebar-open/);
		assert.match(SIDEBAR_BOOT_SCRIPT, /dataset\.sidebar="closed"/);
	});
	it("the open-sidebar button slot is zero-width in the server render unless the boot attribute shows it", () => {
		const html = renderToStaticMarkup(<SidebarProvider><SidebarToggle /></SidebarProvider>);
		assert.match(html, /w-0 -mr-3 in-\[html\[data-sidebar=closed\]\]:w-9/);
	});
	it("has a visible New session entry beside New course that opens the draft chat", () => {
		const src = readFileSync(new URL("../components/sidebar.tsx", import.meta.url), "utf8");
		assert.match(src, /data-testid="new-session"\s+onClick=\{\(\) => router\.push\("\/chat\/new"\)\}/);
		assert.ok(src.indexOf('data-testid="new-session"') < src.indexOf('data-testid="new-course"'));
		assert.match(src, /New session\s/);
	});
});
