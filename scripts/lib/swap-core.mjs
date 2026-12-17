/** Pure parts of scripts/build-swap.mjs: env parsing and the swap step order. No OS access; fs/proc are injected. */

export const EXIT = { OK: 0, BUILD_FAILED: 1, ABORTED: 2, START_GATE: 3, SWAP_FAILED_ROLLED_BACK: 4, HEALTH_FAILED_ROLLED_BACK: 5, ROLLBACK_FAILED: 6 };

const num = (v, dflt = undefined) => { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n > 0 ? n : dflt; };

/** A --from build that is the build already live (same BUILD_ID as .next) would "deploy" nothing and hide a stale folder.
 *  Returns the shared BUILD_ID when they clash, otherwise null. Missing or blank ids never clash. */
export function liveBuildClash(fromId, liveId) {
	const f = String(fromId ?? "").trim(), l = String(liveId ?? "").trim();
	return f && l && f === l ? f : null;
}

/** Commit limits from env, as percent of the commit limit. Defaults: abort 77, start gate 70.
 *  LH_BUILD_COMMIT_LIMIT_GB / LH_BUILD_START_MAX_GB (absolute GB) win when `totalGb` (the machine's commit limit) is known.
 *  Abort is capped at 95; the start gate never exceeds the abort limit. */
export function parseLimits(env, totalGb) {
	const pct = (gbKey, pctKey, dflt) => {
		const gb = num(env[gbKey]);
		return totalGb > 0 && gb ? (gb / totalGb) * 100 : num(env[pctKey], dflt);
	};
	const abort = Math.min(95, pct("LH_BUILD_COMMIT_LIMIT_GB", "LH_BUILD_COMMIT_LIMIT", 77));
	const startMax = Math.min(abort, pct("LH_BUILD_START_MAX_GB", "LH_BUILD_START_MAX", 70));
	return { abort, startMax };
}

/** Servers from LH_SWAP_SERVERS="3000;3001:LH_DATA_DIR=C:\x\walk-data" (';'-separated; "port[:KEY=VAL[,KEY=VAL]]").
 *  Default: ports 3000 and 3001, 3001 with LH_DATA_DIR=<scratch>\walk-data. Each gets a log <scratch>\server<port>.log. */
export function parseServers(env, sep = "\\") {
	const scratch = env.LH_SWAP_SCRATCH;
	if (!scratch) throw new Error("LH_SWAP_SCRATCH (directory for server logs) is required");
	const spec = env.LH_SWAP_SERVERS || `3000;3001:LH_DATA_DIR=${scratch}${sep}walk-data`;
	return spec.split(";").map((s) => s.trim()).filter(Boolean).map((part) => {
		const i = part.indexOf(":");
		const port = Number(i < 0 ? part : part.slice(0, i));
		if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`bad server port in LH_SWAP_SERVERS: ${part}`);
		const extraEnv = {};
		if (i >= 0) for (const kv of part.slice(i + 1).split(",")) { const j = kv.indexOf("="); if (j > 0) extraEnv[kv.slice(0, j)] = kv.slice(j + 1); }
		return { port, env: extraEnv, log: `${scratch}${sep}server${port}.log` };
	});
}

/** Routes a fresh server loads on first request (each page's server code compiles/loads then: 4-14 s cold). GET only, in this order.
 *  /api/folders is fetched too, to learn the first folder for /folder/<slug>. */
export const WARM_PATHS = ["/today", "/concepts", "/search", "/review", "/profile", "/api/next", "/api/studyflow", "/api/concepts?today=1", "/api/concepts/map", "/api/today/briefing", "/api/folders"];

/** Slug of the first folder in a GET /api/folders body, or null. */
export function firstFolderSlug(body) {
	try {
		const slug = JSON.parse(body)?.folders?.[0]?.slug;
		return typeof slug === "string" && slug ? slug : null;
	} catch { return null; }
}

/** Warms one server: GETs each of WARM_PATHS once, sequentially, then /folder/<first folder>. Every GET has its own timeout
 *  and any failure (refused, timeout, non-200) is logged and ignored. Logs one line per URL with its time. `fetchFn` is injected. */
export async function warmUp({ port, fetchFn = globalThis.fetch, timeoutMs = 30000, log = (_line) => {} }) {
	const base = `http://127.0.0.1:${port}`;
	const get = async (p) => {
		const t0 = Date.now();
		let status, text = "";
		try {
			const signal = AbortSignal.timeout(timeoutMs);
			const res = await fetchFn(base + p, { method: "GET", signal });
			status = res.status;
			text = await res.text();
		} catch (e) { status = `failed (${e?.name ?? "error"})`; }
		log(`warm ${port} ${p} -> ${status} in ${Date.now() - t0} ms`);
		return text;
	};
	let folder = null;
	for (const p of WARM_PATHS) {
		const text = await get(p);
		if (p === "/api/folders") folder = firstFolderSlug(text);
	}
	if (folder) await get(`/folder/${encodeURIComponent(folder)}`);
	else log(`warm ${port} /folder/<slug> skipped: /api/folders listed no folder`);
}

/**
 * The swap, strictly ordered. `fs`: exists, rename (retrying), rmrf. `proc`: stopServer(spec), startServer(spec), healthy(spec) -> bool,
 * warm(spec, log) (GET-only warm-up, never throws). Returns {code, steps}. Servers are down only between stop and start (seconds).
 * Any failure restores the old .next and restarts the servers. Warm-up runs after a passing health check and after every rollback restart.
 */
export async function runSwap({ fs, proc, servers, dist = ".next", staging = ".next-staging", old = ".next-old", log = () => {} }) {
	const steps = [];
	const step = (s) => { steps.push(s); log(s); };
	const restart = async (why) => { for (const s of servers) { step(`start ${s.port} (${why})`); await proc.startServer(s); } };
	const warmAll = async (why) => { for (const s of servers) { step(`warm ${s.port} (${why})`); await proc.warm(s, (m) => step("  " + m)); } };
	if (!fs.exists(`${staging}/BUILD_ID`)) { step(`refuse: ${staging}/BUILD_ID missing`); return { code: EXIT.BUILD_FAILED, steps }; }
	fs.rmrf(old); steps.push(`rm ${old} (stale)`);
	for (const s of servers) { step(`stop ${s.port}`); await proc.stopServer(s); }
	const hadOld = fs.exists(dist);
	try {
		if (hadOld) { step(`rename ${dist} -> ${old}`); await fs.rename(dist, old); }
		step(`rename ${staging} -> ${dist}`); await fs.rename(staging, dist);
	} catch (e) {
		step(`swap failed: ${e?.message ?? e}`);
		try {
			if (!fs.exists(dist) && hadOld) { step(`rename ${old} -> ${dist} (rollback)`); await fs.rename(old, dist); }
			await restart("rollback");
			await warmAll("rollback");
			return { code: EXIT.SWAP_FAILED_ROLLED_BACK, steps };
		} catch (e2) { step(`rollback failed: ${e2?.message ?? e2}`); return { code: EXIT.ROLLBACK_FAILED, steps }; }
	}
	await restart("new build");
	const bad = [];
	for (const s of servers) { step(`health ${s.port}`); if (!(await proc.healthy(s))) bad.push(s); }
	if (bad.length === 0) { await warmAll("new build"); step(`rm ${old}`); fs.rmrf(old); return { code: EXIT.OK, steps }; }
	step(`health failed on ${bad.map((s) => s.port).join(",")}: rolling back`);
	try {
		for (const s of servers) { step(`stop ${s.port}`); await proc.stopServer(s); }
		step(`rename ${dist} -> ${staging} (keep failed build out of the way)`); await fs.rename(dist, staging);
		if (hadOld) { step(`rename ${old} -> ${dist} (rollback)`); await fs.rename(old, dist); }
		await restart("rollback");
		await warmAll("rollback");
		step(`rm ${staging}`); fs.rmrf(staging);
		return { code: EXIT.HEALTH_FAILED_ROLLED_BACK, steps };
	} catch (e) { step(`rollback failed: ${e?.message ?? e}`); return { code: EXIT.ROLLBACK_FAILED, steps }; }
}

/** Command that starts `next start` hidden and detached, the way the working manual command does: PowerShell Start-Process
 *  gives cmd its own hidden console (a bare detached spawn gives cmd no console, and the server never came up). */
export function serverStartCommand({ port, log }) {
	const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
	// Localhost only (13 Nov): the app has no login and is used on this PC only, so it never listens on the home network.
	const inner = `/c npx next start -p ${port} -H 127.0.0.1 > "${log}" 2>&1`;
	return { file: "powershell", args: ["-NoProfile", "-NonInteractive", "-Command", `Start-Process cmd.exe -ArgumentList ${q(inner)} -WindowStyle Hidden`] };
}
