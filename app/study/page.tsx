import { Suspense } from "react";
import { StudyLink } from "@/components/study-link";

export const dynamic = "force-dynamic";
export const metadata = { title: "Study · Learning Harness" };

export default function StudyPage() {
	return <Suspense><StudyLink /></Suspense>;
}
