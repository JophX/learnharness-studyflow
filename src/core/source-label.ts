/** Display only: the original path remains the source's identity/provenance.
 * Keep spelling and punctuation exactly; remove only the final extension. */
export function sourceFileLabel(filePath: string): string {
	const base = filePath.split(/[\\/]/).pop() || filePath;
	return base.replace(/\.[^.]+$/, "") || base;
}

const titleCase = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** Readable name for a cluster built from a course file: drops the "(hash)" suffix and the extension, leads with the course
 * ("MATRIS") and says the file's role ("old exam 2022-12-14", "textbook mikkelsen", "spec no1"). Display only. */
export function materialLabel(filePath: string): string {
	if (!/\([0-9a-f]{8,}\)\s*(\.[^.\/]+)?$/i.test(filePath)) return sourceFileLabel(filePath); // not hashed course material: the exact filename stays
	const parts = filePath.split(/[\/]/).filter(Boolean);
	const name = sourceFileLabel(parts.pop() ?? filePath).replace(/\s*\([0-9a-f]{8,}\)\s*$/i, "").trim();
	if (parts.length === 0) return name;
	const course = /^[a-z0-9]{1,6}$/i.test(parts[0]!) ? parts[0]!.toUpperCase() : titleCase(parts[0]!);
	const folders = parts.slice(1).map((f) => f.toLowerCase());
	if (folders.includes("exams")) return `${course} · old exam ${name.replace(/^exam[\s_-]*/i, "")}`;
	if (folders.includes("textbook")) return `${course} · textbook ${name}`;
	if (folders.includes("specification")) return `${course} · spec ${name}`;
	const role = folders.filter((f) => f !== name.toLowerCase());
	return `${course} · ${[...role, name].join(" ")}`;
}
