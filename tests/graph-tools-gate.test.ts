/**
 * item 24: the prober and practice register the graph map readers only when the gate is on AND the graph holds
 * something (an empty graph cost a dead 6.7 s model turn); the automatic extraction default is off.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graphToolsOpen, resolveSettings } from "../src/core/settings-resolution.ts";
import { practiceTools } from "../src/agent/tools/practice.ts";
import { createProberTools } from "../src/agent/tools.ts";
import { FACTORY_SETTINGS } from "../src/core/settings.ts";

const GRAPH_TOOLS = ["list_sessions", "list_propositions"];
const on = { graph: { enabled: true }, agent: { graphTools: {} } };
const chatStore = { getChat: () => null, listChats: () => [] } as never;
const graphStore = { readNodes: () => [] } as never;

/** The composition root's gate, as chat-handler spells it. */
const gated = (effective: typeof on, nodes: number) => (graphToolsOpen(effective, nodes) ? { graphStore } : {});

describe("graph tools gate on a non-empty graph", () => {
	it("graphToolsOpen: needs the switch and at least one node", () => {
		assert.equal(graphToolsOpen(on, 0), false);
		assert.equal(graphToolsOpen(on, 3), true);
		assert.equal(graphToolsOpen({ graph: { enabled: false }, agent: { graphTools: {} } }, 3), false);
		assert.equal(graphToolsOpen({ graph: { enabled: true }, agent: { graphTools: { enabled: false } } }, 3), false);
	});

	it("prober tool list: no graph tools on an empty graph, all of them on a non-empty one", () => {
		const base = { chatStore, deliver: () => {}, jobStore: {} as never, spawn: () => {}, searchAvailable: false };
		const empty = Object.keys(createProberTools({ ...base, ...gated(on, 0) } as never));
		const full = Object.keys(createProberTools({ ...base, ...gated(on, 2) } as never));
		for (const t of GRAPH_TOOLS) {
			assert.ok(!empty.includes(t), `${t} must be absent on an empty graph`);
			assert.ok(full.includes(t), `${t} must be present on a non-empty graph`);
		}
	});

	it("practice tool list: same", () => {
		const mk = (nodes: number) => Object.keys(practiceTools({ chatId: "c", chatStore, ...(graphToolsOpen(on, nodes) ? { graph: { chatStore, graphStore } } : {}) } as never));
		for (const t of GRAPH_TOOLS) {
			assert.ok(!mk(0).includes(t), `${t} absent when empty`);
			assert.ok(mk(1).includes(t), `${t} present when non-empty`);
		}
	});
});

describe("graph default", () => {
	it("is on (restored 12 Nov): extraction runs and the graph tools open once the graph holds something; the user can turn it off", () => {
		assert.equal(FACTORY_SETTINGS.graph.enabled, true);
		assert.equal(resolveSettings(null).graph.enabled, true);
		assert.equal(resolveSettings({ version: 1, graph: { enabled: false } }).graph.enabled, false);
	});
});
