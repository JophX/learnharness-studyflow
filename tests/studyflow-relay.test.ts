/**
 * THE RELAY GUARD (docs/STUDYFLOW_SEAMS.md 3.3): no silent seam between the study app and StudyFlow.
 *   1. every StudyFlow catalog action (snapshot src/server/studyflow-catalog.json, kept equal to the StudyFlow repo when it
 *      is on this machine) is relayed or excluded with a reason; every registry name still exists in StudyFlow
 *   2. every piece of app state (the interfaces' fields, read from the TypeScript source) is declared with its relay
 *   3. every action the app calls by name exists in StudyFlow and is declared as an app relay
 * Fails on any new StudyFlow action or app state nobody has thought about.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";
import { APP_STATE_KINDS, EXCLUDED, RELAYS, exclusionByKind, relayGaps, relayedActions } from "../src/server/studyflow-relay.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
type CatalogAction = { name: string; aliases: string[]; kind: string; params: string[] };
const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, "src/server/studyflow-catalog.json"), "utf8")) as { actions: CatalogAction[] };
const catalog = snapshot.actions;

describe("the relay guard", () => {
	it("the snapshot is StudyFlow's catalog as the repo serves it now (refresh: node scripts/refresh-studyflow-catalog.mjs)", async (t) => {
		const { catalogFromRepo, DEFAULT_SF_REPO } = await import("../scripts/refresh-studyflow-catalog.mjs");
		if (!fs.existsSync(path.join(DEFAULT_SF_REPO, "scratch_inspect", "module6_triggers.js"))) { t.skip("the StudyFlow repo is not on this machine"); return; }
		const live = (catalogFromRepo() as CatalogAction[]).map((a) => `${a.name}:${a.kind}:${a.aliases.join(",")}`);
		assert.deepEqual(live, catalog.map((a) => `${a.name}:${a.kind}:${a.aliases.join(",")}`));
	});

	it("every catalog action is relayed or excluded with a reason, and every registry name exists in StudyFlow", () => {
		assert.ok(catalog.length > 100, "the snapshot holds the catalog");
		assert.deepEqual(relayGaps(catalog), []);
		for (const [name, reason] of Object.entries(EXCLUDED)) assert.ok(reason.trim().length > 20, `${name} has a written reason`);
	});

	it("the check itself catches an action nobody declared (and a stale registry name)", () => {
		const fake = [...catalog, { name: "brand_new_action", aliases: [], kind: "write", params: [] }];
		assert.deepEqual(relayGaps(fake), ["brand_new_action (write): not relayed and not excluded"]);
		assert.ok(relayGaps(catalog.filter((a) => a.name !== "log_focus_session")).some((g) => g.startsWith("log_focus_session: in the registry")));
		assert.equal(exclusionByKind("write", "anything"), null, "a write is never excluded by class");
	});

	it("every row says how each direction travels, or why it does not", () => {
		const kinds = new Set<string>();
		for (const r of RELAYS) {
			assert.ok(!kinds.has(r.kind), `one row per kind: ${r.kind}`);
			kinds.add(r.kind);
			assert.ok(r.appToSf.length || r.sfToApp.length || r.exclusion, `${r.kind} relays something or says why not`);
			if (!r.appToSf.length || !r.sfToApp.length) assert.ok(r.exclusion || r.owner === "sf" || r.kind === "change-watch", `${r.kind}: a missing direction has a reason`);
		}
	});

	it("every app state field is declared with its relay (read from the TypeScript interfaces)", () => {
		const fieldsOf = (file: string, iface: string): string[] => {
			const src = ts.createSourceFile(file, fs.readFileSync(path.join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);
			let out: string[] | null = null;
			const visit = (n: ts.Node) => {
				if (ts.isInterfaceDeclaration(n) && n.name.text === iface) out = n.members.flatMap((m) => (m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) ? [m.name.text] : []));
				ts.forEachChild(n, visit);
			};
			visit(src);
			assert.ok(out, `${iface} found in ${file}`);
			return out!;
		};
		const strict: [string, string][] = [["src/store/folders.ts", "FolderFile"], ["src/server/studyflow.ts", "StudySession"], ["src/server/studyflow.ts", "StudyNow"], ["src/core/contracts/course-plan.ts", "Module"]];
		const kinds = new Map(RELAYS.map((r) => [r.kind, r]));
		const missing: string[] = [];
		for (const [file, iface] of strict) {
			for (const f of fieldsOf(file, iface)) {
				const v = APP_STATE_KINDS[`${iface}.${f}`];
				if (!v) { missing.push(`${iface}.${f}`); continue; }
				assert.ok(v.startsWith("app:") ? v.length > 10 : kinds.has(v), `${iface}.${f} -> ${v}: an app-owned reason or a relay kind`);
			}
		}
		assert.deepEqual(missing, [], "new app state: declare it in APP_STATE_KINDS (studyflow-relay.ts) with its relay, or app: and why it stays here");
		const chat = new Set(fieldsOf("src/core/contracts/chat.ts", "ChatRecord"));
		for (const k of Object.keys(APP_STATE_KINDS).filter((k) => k.startsWith("ChatRecord."))) assert.ok(chat.has(k.slice("ChatRecord.".length)), `${k} exists`);
		for (const [k, v] of Object.entries(APP_STATE_KINDS)) {
			const iface = k.split(".")[0]!;
			if (strict.some(([, i]) => i === iface) || iface === "ChatRecord") assert.ok(v.startsWith("app:") || kinds.has(v), `${k}: ${v}`);
		}
	});

	it("every action the app calls by name exists in StudyFlow and is declared as the app's own relay", () => {
		const names = new Set(catalog.flatMap((a) => [a.name, ...a.aliases]));
		const relayed = relayedActions();
		const files: string[] = [];
		const walk = (dir: string) => { for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name)) files.push(p); } };
		walk("src");
		const called = new Map<string, string>();
		for (const f of files) {
			const text = fs.readFileSync(path.join(ROOT, f), "utf8");
			const sfFile = /studyflow|anchor-attendance|course-facts|canvas-to-studyflow/.test(f);
			const re = sfFile ? /\b(?:call|studyflowCall|post|runAction|relayWrite|c)\(\s*"([a-z][a-z0-9_]+)"|\baction:\s*"([a-z][a-z0-9_]+)"|\badd\(`[^`]*`,\s*"([a-z][a-z0-9_]+)"/g : /\b(?:studyflowCall|runAction|relayWrite)\(\s*"([a-z][a-z0-9_]+)"/g;
			for (const m of text.matchAll(re)) called.set(m[1] ?? m[2] ?? m[3]!, f);
		}
		assert.ok(called.has("log_focus_session") && called.has("get_cockpit_state") && called.has("reflect_session"), `the scan finds the app's calls: ${[...called.keys()].join(", ")}`);
		const unknown = [...called].filter(([n]) => !names.has(n)).map(([n, f]) => `${n} (${f})`);
		assert.deepEqual(unknown, [], "the app calls an action StudyFlow does not serve");
		const undeclared = [...called].filter(([n]) => !(relayed.get(n) ?? []).some((x) => x.via !== "assistant")).map(([n, f]) => `${n} (${f})`);
		assert.deepEqual(undeclared, [], "an action the app calls by itself must be a relay row's outbox, live, read or transport action");
	});
});
