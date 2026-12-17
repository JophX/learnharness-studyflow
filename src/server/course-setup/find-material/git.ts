/**
 * Shallow clone of a public Git repository into a temp folder (under data/tmp), then a list of its files.
 * Never prompts for a password, never follows symlinks, never fetches submodules, and removes the .git folder.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface RepoFile { rel: string; abs: string; size: number }
export type CloneResult = { ok: true; dir: string; files: RepoFile[] } | { ok: false; why: string; fix: string };
export interface CloneOptions {
	/** Tests clone from a local folder (file://); real runs allow only http(s). */
	allowLocal?: boolean;
	timeoutMs?: number;
	signal?: AbortSignal;
}

function walk(root: string, dir: string, out: RepoFile[]): void {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		if (e.name === ".git") continue;
		const abs = path.join(dir, e.name);
		if (e.isSymbolicLink()) continue;
		if (e.isDirectory()) walk(root, abs, out);
		else if (e.isFile()) out.push({ rel: path.relative(root, abs).split(path.sep).join("/"), abs, size: fs.statSync(abs).size });
	}
}

export function cloneShallow(url: string, dest: string, o: CloneOptions = {}): Promise<CloneResult> {
	const okScheme = /^https?:\/\//i.test(url) || (o.allowLocal && /^file:\/\//i.test(url));
	if (!okScheme) return Promise.resolve({ ok: false, why: "that is not an https Git address", fix: "Paste the repository's https address (the one you would open in a browser)." });
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	const args = [
		"-c", "credential.helper=", "-c", "core.symlinks=false", "-c", "protocol.ext.allow=never", "-c", "core.longpaths=true",
		"clone", "--depth", "1", "--single-branch", "--no-tags", "--no-recurse-submodules", "--", url, dest,
	];
	return new Promise((resolve) => {
		execFile("git", args, {
			timeout: o.timeoutMs ?? 20 * 60_000,
			maxBuffer: 4 * 1024 * 1024,
			windowsHide: true,
			...(o.signal ? { signal: o.signal } : {}),
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "echo", SSH_ASKPASS: "echo" },
		}, (err, _stdout, stderr) => {
			if (err) {
				fs.rmSync(dest, { recursive: true, force: true });
				const text = `${stderr ?? ""}`;
				if ((err as NodeJS.ErrnoException).code === "ENOENT") return resolve({ ok: false, why: "Git is not installed on this computer", fix: "Install Git, or download the repository as a zip from its page and drop it here." });
				if (o.signal?.aborted) return resolve({ ok: false, why: "it was stopped", fix: "Run Find course material again to continue." });
				if (/Authentication failed|could not read Username|terminal prompts disabled|Permission denied|HTTP Basic|403|401/i.test(text)) return resolve({ ok: false, why: "the repository is private (it asks for a login)", fix: "Download the repository as a zip from its page while you are signed in, and drop the zip here." });
				if (/not found|does not exist|Repository not found|404/i.test(text)) return resolve({ ok: false, why: "the repository was not found (or it is private, which sites show as not found)", fix: "Check the address, or download the repository as a zip and drop it here." });
				return resolve({ ok: false, why: `the clone failed (${text.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 160) ?? "no reason given"})`, fix: "Try again, or download the repository as a zip and drop it here." });
			}
			try {
				fs.rmSync(path.join(dest, ".git"), { recursive: true, force: true });
				const files: RepoFile[] = [];
				walk(dest, dest, files);
				resolve({ ok: true, dir: dest, files });
			} catch (e) {
				resolve({ ok: false, why: `the clone could not be read (${e instanceof Error ? e.message : String(e)})`, fix: "Try again, or download the repository as a zip and drop it here." });
			}
		});
	});
}
