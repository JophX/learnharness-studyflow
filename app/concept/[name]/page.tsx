import { ConceptAtlas } from "@/components/concept-atlas";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }) {
	const { name } = await params;
	return { title: `${decodeURIComponent(name)} · Learning Harness` };
}

export default async function ConceptPage({ params }: { params: Promise<{ name: string }> }) {
	const { name } = await params;
	return <ConceptAtlas key={name} name={decodeURIComponent(name)} />;
}
