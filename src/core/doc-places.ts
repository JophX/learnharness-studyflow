/** Where a concept appears, for a request to the teacher: each document once, its pages together. */
export interface DocPlace { doc?: string; docTitle: string; folderTitle: string; page?: number }

export function groupDocPlaces(docs: readonly DocPlace[], maxDocs = 4): string[] {
	const groups = new Map<string, { title: string; folder: string; pages: number[] }>();
	for (const d of docs) {
		const key = d.doc ?? `${d.folderTitle}\u0000${d.docTitle}`;
		const g = groups.get(key) ?? groups.set(key, { title: d.docTitle, folder: d.folderTitle, pages: [] }).get(key)!;
		if (d.page && !g.pages.includes(d.page)) g.pages.push(d.page);
	}
	return [...groups.values()].slice(0, maxDocs).map((g) => {
		const pages = g.pages.sort((a, b) => a - b);
		return `"${g.title}" (${g.folder}${pages.length ? `, ${pages.length > 1 ? "pp." : "p."} ${pages.join(", ")}` : ""})`;
	});
}
