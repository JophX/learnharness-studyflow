/**
 * Plain-object records keyed by names from the user's material (concepts, units, folders, skills) are unsafe to
 * read with `rec[name]`: a concept called "constructor", "toString" or "__proto__" finds an inherited member.
 * Read through `own`, write through `setOwn` (a plain `rec["__proto__"] = x` changes the prototype instead).
 */
export function own<T>(rec: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined {
	return rec && Object.hasOwn(rec, key) ? rec[key] : undefined;
}

export function setOwn<T>(rec: Record<string, T>, key: string, value: T): void {
	Object.defineProperty(rec, key, { value, writable: true, enumerable: true, configurable: true });
}
