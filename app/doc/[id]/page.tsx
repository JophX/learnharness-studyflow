import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DocReader } from "@/components/doc-reader";
import { getDoc } from "@/src/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return { title: `${getDoc(id)?.title ?? "Document"} · Learning Harness` };
}

export default async function DocPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getDoc(id)) notFound();
	return <Suspense><DocReader key={id} id={id} /></Suspense>;
}
