"use client";

import { useEnglishNames } from "@/components/concept-english";

/** A concept's name as taught, with the English equivalent beside it when the name is not English. */
export function ConceptName({ name, label }: { name: string; label?: string }) {
	const en = useEnglishNames().get(name);
	return <>{label ?? name}{en && <span className="font-normal text-muted-foreground"> ({en})</span>}</>;
}
