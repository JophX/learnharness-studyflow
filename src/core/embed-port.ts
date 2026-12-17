/**
 * The embedding port: texts in, unit vectors out, with the model and dimension recorded per vector so a
 * change of model is noticed and re-embeds (the stored vector is stale when its model or text differs).
 */
import { normalize, type Vec } from "./concept-tree.ts";

export interface Embedder {
	/** Stable id of the model, stored with every vector. */
	model: string;
	/** Embed passages (documents), in order. */
	embed(texts: readonly string[]): Promise<Vec[]>;
}

import { own } from "./own.ts";

export interface StoredVector { text: string; model: string; dim: number; v: number[] }

/** Which glosses need (re)embedding: new, text changed, or embedded by another model. */
export function staleKeys(want: ReadonlyMap<string, string>, have: Readonly<Record<string, StoredVector>>, model: string): string[] {
	return [...want].filter(([k, text]) => { const h = own(have, k); return !h || h.model !== model || h.text !== text || h.v.length !== h.dim; }).map(([k]) => k);
}

export const toStored = (text: string, model: string, v: readonly number[]): StoredVector => { const u = normalize(v); return { text, model, dim: u.length, v: u.map((x) => Math.round(x * 1e5) / 1e5) }; };

export interface EmbedGuard {
	/** Windows commit charge, 0..1. */
	commitCharge: () => number;
	buildRunning: () => boolean;
}
/** Throws when the machine is not fit for the embedding job; call before loading anything. */
export function assertFit(g: EmbedGuard, maxCharge = 0.8): void {
	if (g.buildRunning()) throw new Error("A build is running; the embedding job waits.");
	const c = g.commitCharge();
	if (c > maxCharge) throw new Error(`Commit charge is ${Math.round(c * 100)}% (over ${Math.round(maxCharge * 100)}%); the embedding job did not start.`);
}

/** Gemini embedding over REST (Google AI Studio key). Batches, backs off on 429. fetch/sleep are injectable for tests. */
export function geminiEmbedder(o: { key: () => string | undefined; model?: string; dim?: number; batch?: number; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; retries?: number }): Embedder {
	const model = o.model ?? "gemini-embedding-001";
	const f = o.fetch ?? fetch;
	const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	return {
		model: `${model}${o.dim ? `@${o.dim}` : ""}`,
		async embed(texts) {
			const key = o.key();
			if (!key) throw new Error("No Gemini key: set GEMINI_API_KEY or add it in Settings.");
			const out: Vec[] = [];
			const size = o.batch ?? 100;
			for (let i = 0; i < texts.length; i += size) {
				const part = texts.slice(i, i + size);
				const body = JSON.stringify({ requests: part.map((t) => ({ model: `models/${model}`, content: { parts: [{ text: t }] }, taskType: "SEMANTIC_SIMILARITY", ...(o.dim ? { outputDimensionality: o.dim } : {}) })) });
				for (let attempt = 0; ; attempt++) {
					const r = await f(`https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents`, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, body });
					if (r.status === 429 && attempt < (o.retries ?? 5)) { await sleep(Math.min(60000, 1000 * 2 ** attempt)); continue; }
					if (!r.ok) throw new Error(`Gemini embedding failed: ${r.status}`);
					const j = (await r.json()) as { embeddings?: { values: number[] }[] };
					if (!j.embeddings || j.embeddings.length !== part.length) throw new Error("Gemini embedding returned the wrong number of vectors.");
					out.push(...j.embeddings.map((e) => normalize(e.values)));
					break;
				}
			}
			return out;
		},
	};
}

/** A feature-extraction pipeline: what @huggingface/transformers' pipeline() returns. */
export type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: true }) => Promise<{ tolist(): number[][] }>;

/** Local EmbeddingGemma (quantized). The model loads only inside embed(), as a short job; load is injectable so tests never download. */
export function localEmbedder(o: { load?: () => Promise<Extractor>; model?: string; batch?: number; guard?: EmbedGuard } = {}): Embedder {
	const id = o.model ?? "onnx-community/embeddinggemma-300m-ONNX";
	return {
		model: `${id}:q8`,
		async embed(texts) {
			if (o.guard) assertFit(o.guard);
			const load = o.load ?? (async () => {
				const spec = "@huggingface/transformers";
				const { pipeline } = (await import(/* webpackIgnore: true */ spec)) as { pipeline: (t: string, m: string, c: object) => Promise<Extractor> };
				return pipeline("feature-extraction", id, { dtype: "q8" });
			});
			const run = await load();
			const out: Vec[] = [];
			const size = o.batch ?? 16;
			for (let i = 0; i < texts.length; i += size) {
				if (o.guard) assertFit(o.guard);
				const t = await run(texts.slice(i, i + size).map((x) => `title: none | text: ${x}`), { pooling: "mean", normalize: true });
				out.push(...t.tolist().map((v) => normalize(v)));
			}
			return out;
		},
	};
}
