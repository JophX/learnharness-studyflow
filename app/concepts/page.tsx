import { Suspense } from "react";
import { ConceptMap } from "@/components/concept-map";

export const dynamic = "force-dynamic";
export const metadata = { title: "Concepts · Learning Harness" };

export default function ConceptsPage() {
	return <Suspense><ConceptMap /></Suspense>;
}
