import { LibrarySearch } from "@/components/library-search";

export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
	const { q } = await searchParams;
	return { title: `${q ? `${q} · ` : ""}Search · Learning Harness` };
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
	const { q } = await searchParams;
	return <LibrarySearch initial={typeof q === "string" ? q : ""} />;
}
