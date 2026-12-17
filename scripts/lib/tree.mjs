/** Junction-safe tree copy and delete. A junction/symlink is a LINK to a package elsewhere (.next/node_modules, see remote-build.mjs):
 *  deleting must unlink it and never touch its target; copying must recreate it, not duplicate the target's files. */
import { cpSync, lstatSync, readdirSync, readlinkSync, rmSync, symlinkSync, unlinkSync, rmdirSync } from "node:fs";
import path from "node:path";

const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

/** Delete `p` (file, dir or link) without ever following a link. */
export function removeTree(p) {
	if (isLink(p)) { try { unlinkSync(p); } catch { rmdirSync(p); } return; } // junctions: rmdir removes the link only
	let entries;
	try { entries = readdirSync(p, { withFileTypes: true }); } catch { rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); return; }
	for (const e of entries) removeTree(path.join(p, e.name));
	rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

/** Copy src -> dst; links are recreated as junctions to the same target, not followed. */
export function copyTree(src, dst) {
	const links = [];
	const walk = (s, d) => {
		for (const e of readdirSync(s, { withFileTypes: true })) {
			const sp = path.join(s, e.name), dp = path.join(d, e.name);
			if (isLink(sp)) links.push([dp, readlinkSync(sp)]);
			else if (e.isDirectory()) walk(sp, dp);
		}
	};
	cpSync(src, dst, { recursive: true, filter: (s) => !isLink(s) });
	walk(src, dst);
	for (const [dp, target] of links) symlinkSync(target, dp, "junction");
}
