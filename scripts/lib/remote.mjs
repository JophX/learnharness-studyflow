/** Shared by remote-build.mjs and remote-tsc.mjs: ssh options, shell quoting, spawn helpers, streaming pipe. */
import { spawn, spawnSync } from "node:child_process";

// ControlPath=none: a multiplexing master forked by the first ssh keeps our pipes open and the call never returns.
export const SSH = ["-x", "-o", "BatchMode=yes", "-o", "ControlPath=none", "-o", "ServerAliveInterval=30"];
export const sh = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
/** True for a ssh transport failure (exit 255 plus a reset/kex/closed message); false for a real remote command failure, which must never be retried. */
export const isConnectionFailure = (status, stderr = "") => status === 255 && /kex_exchange_identification|Connection reset|Connection closed|client_loop: send disconnect|Broken pipe|Connection timed out/i.test(stderr);
export const BACKOFF_MS = [5000, 20000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Run fn up to 3 times; retry only errors flagged `.connection`, after 5 s then 20 s. `before` runs ahead of each retry (clear partial output). */
export async function retryConnection(fn, { before, backoff = BACKOFF_MS, log = console.error } = {}) {
	for (let i = 0; ; i++) {
		try { return await fn(); } catch (e) {
			if (!e?.connection || i >= backoff.length) throw e;
			log(`ssh connection failed (${e.message}); retry ${i + 1}/${backoff.length} in ${backoff[i] / 1000}s`);
			await sleep(backoff[i]);
			await before?.();
		}
	}
}
const connErr = (msg, status, stderr) => Object.assign(new Error(msg), { connection: isConnectionFailure(status, stderr) });
const syncRun = (cmd, args, inherit) => { const r = spawnSync(cmd, args, { windowsHide: true, stdio: ["ignore", inherit ? "inherit" : "pipe", "pipe"], encoding: "utf8" }); if (r.stderr) process.stderr.write(r.stderr); if (r.error || r.status !== 0) throw connErr(`${cmd} ${args.slice(0, 3).join(" ")} failed (${r.error?.code ?? r.status})`, r.status, r.stderr ?? ""); return r.stdout; };
/** Sync call; an ssh call retries on connection-level failure only (the scripts passed to ssh are safe to repeat). */
export const run = (cmd, args, inherit = true) => {
	if (cmd !== "ssh") return syncRun(cmd, args, inherit);
	for (let i = 0; ; i++) {
		try { return syncRun(cmd, args, inherit); } catch (e) {
			if (!e.connection || i >= BACKOFF_MS.length) throw e;
			console.error(`ssh connection failed (${e.message}); retry ${i + 1}/${BACKOFF_MS.length} in ${BACKOFF_MS[i] / 1000}s`);
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, BACKOFF_MS[i]);
		}
	}
};
/** a.stdout -> b.stdin (b runs in cwd), resolve when both exit 0. Any stream/child 'error' (EPIPE, ECONNRESET, spawn failure) or
 *  non-zero exit rejects at once with a readable message and kills the other side, so a dead ssh cannot leave git archive hanging. */
export const pipe = (a, b, cwd = undefined) => new Promise((ok, bad) => {
	const pa = spawn(a[0], a.slice(1), { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }), pb = spawn(b[0], b.slice(1), { windowsHide: true, stdio: ["pipe", "inherit", "pipe"], cwd });
	const kids = [pa, pb];
	let settled = false, ca, cb, err = "";
	for (const c of kids) c.stderr.on("data", (d) => { err += d; process.stderr.write(d); });
	const fail = (msg) => {
		if (settled) return;
		settled = true;
		for (const c of kids) if (c.exitCode === null && c.signalCode === null) c.kill();
		bad(Object.assign(new Error(`pipe ${a[0]} | ${b[0]}: ${msg}`), { connection: [[a, pa], [b, pb]].filter(([x]) => x[0] === "ssh").every(([, c]) => c.exitCode === null || c.exitCode === 255) && isConnectionFailure(255, err) }));
	};
	const onErr = (who) => (e) => fail(`${who} ${e.code ?? e.message}`);
	pa.on("error", onErr(`${a[0]} spawn/io`));
	pb.on("error", onErr(`${b[0]} spawn/io`));
	pa.stdout.on("error", onErr(`${a[0]} stdout`));
	pb.stdin.on("error", onErr(`write to ${b[0]}`));
	let aEnded = false;
	pa.stdout.on("end", () => { aEnded = true; });
	pa.stdout.pipe(pb.stdin);
	const fin = () => { if (settled || ca === undefined || cb === undefined) return; settled = true; (ca === 0 && cb === 0) ? ok() : bad(Object.assign(new Error(`pipe ${a[0]} | ${b[0]} failed (${ca}/${cb})`), { connection: isConnectionFailure(ca === 255 || cb === 255 ? 255 : 0, err) })); };
	pa.on("exit", (c) => { ca = c; if (c !== 0) fail(`${a[0]} exited ${c}`); else fin(); });
	// a consumer that exits 0 before the producer's output ended read a truncated stream: that is a failure, not success
	pb.on("exit", (c) => { cb = c; if (c !== 0) fail(`${b[0]} exited ${c}`); else if (!aEnded) fail(`${b[0]} exited before ${a[0]} finished writing`); else fin(); });
});
