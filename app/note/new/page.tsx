import { Suspense } from "react";
import { NewNote } from "@/components/library-section";

export const dynamic = "force-dynamic";
export const metadata = { title: "New note · Learning Harness" };

export default function NewNotePage() {
	return <Suspense><NewNote /></Suspense>;
}
