/** Today's StudyFlow hook asks for the plan on mount (plain, not ?fresh=1) and exposes it when it resolves; events do not force a slow server re-read. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test, afterEach } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { useStudyflow } from "../components/studyflow-panel.tsx";
import { setDedupeFetch } from "../lib/dedupe-fetch.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined, host: HTMLElement | undefined;
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); setDedupeFetch(null); });

function Probe() { const sf = useStudyflow(); return <span>{sf.data ? sf.data.blocks.map((b) => b.title).join(",") : "loading"}</span>; }

test("requests /api/studyflow on mount and renders the blocks; chats-changed refetches without ?fresh=1", async () => {
	const urls: string[] = [];
	setDedupeFetch((async (u: string) => { urls.push(u); return Response.json({ connected: true, ok: true, blocks: [{ title: "Paper selection" }], work: [], exams: [], courses: [], courseFolders: {}, outbox: 0, execUrl: null, pending: [] }); }) as unknown as typeof fetch);
	let emit: (name: string) => void = () => {};
	const connect = () => ({ onEvent: (name: string, cb: (raw: string) => void) => { if (name === "chats-changed") emit = () => cb("{}"); }, onOpen() {}, close() {} });
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<ServerEventsProvider connect={connect as never}><Probe /></ServerEventsProvider>));
	assert.deepEqual(urls, ["/api/studyflow"]);
	assert.equal(host.textContent, "Paper selection");
	await act(async () => emit("chats-changed"));
	assert.deepEqual(urls, ["/api/studyflow", "/api/studyflow"]);
});
