/** The meaning tree's state: mind/tree.json (structure + names) and mind/gloss-vectors.json (one stored vector per concept). */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emptyTreeState, type TreeState } from "../core/concept-tree.ts";
import type { StoredVector } from "../core/embed-port.ts";
import type { LayoutCache } from "../core/concept-map.ts";

const file = (n: string) => path.join(PATHS.data, "mind", n);
const readJson = <T>(n: string, fallback: T): T => {
	try { return JSON.parse(fs.readFileSync(file(n), "utf8")) as T; } catch { return fallback; }
};
const writeJson = (n: string, v: unknown) => {
	fs.mkdirSync(path.dirname(file(n)), { recursive: true });
	fs.writeFileSync(`${file(n)}.tmp`, JSON.stringify(v));
	fs.renameSync(`${file(n)}.tmp`, file(n));
};

export const loadTreeState = (): TreeState | null => { const s = readJson<TreeState | null>("tree.json", null); return s && Array.isArray(s.topics) ? s : null; };
export const saveTreeState = (s: TreeState) => writeJson("tree.json", s);
export const treeStateOrEmpty = () => loadTreeState() ?? emptyTreeState();
export const loadVectors = () => readJson<Record<string, StoredVector>>("gloss-vectors.json", {});
export const saveVectors = (v: Record<string, StoredVector>) => writeJson("gloss-vectors.json", v);
/** Where each concept sits on the map (UMAP of its gloss vector), kept so the map never refits: mind/map-layout.json. */
export const loadMapLayout = () => readJson<LayoutCache | null>("map-layout.json", null);
export const saveMapLayout = (l: LayoutCache) => writeJson("map-layout.json", l);
