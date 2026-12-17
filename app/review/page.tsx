import { Suspense } from "react";
import { ReviewView } from "@/components/review-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review · Learning Harness" };

export default function ReviewPage() {
	return <Suspense><ReviewView /></Suspense>;
}
