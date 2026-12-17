/**
 * A document added from a file is titled by its file name ("l00-opengl-intro-slides"). Where a title is shown to a
 * person, a name that is a file slug (no spaces, words joined by - or _) reads as words; anything already written
 * with spaces is a real title and stays. A leading folder path ("Compendia/…") is kept. Pure.
 */
const SLUG = /^[^\s/]+$/;
export function readableDocTitle(title: string): string {
	const cut = title.lastIndexOf("/");
	const head = cut >= 0 ? title.slice(0, cut + 1) : "";
	const name = title.slice(cut + 1);
	// A bare lowercase file name ("compendium") is shown with a capital, like any title.
	if (/^[a-zåäö][a-zåäö0-9]*$/.test(name)) return `${head}${name.charAt(0).toUpperCase()}${name.slice(1)}`;
	if (!SLUG.test(name) || !/[-_]/.test(name)) return title;
	const words = name.split(/[-_]+/).filter(Boolean);
	if (words.length < 2) return title;
	// A lecture or lab code ("l00", "ex3") is a label, shown in capitals.
	const first = /^[a-z]{1,3}\d+$/i.test(words[0]!) ? words[0]!.toUpperCase() : words[0]!.charAt(0).toUpperCase() + words[0]!.slice(1);
	return `${head}${[first, ...words.slice(1)].join(" ")}`;
}
