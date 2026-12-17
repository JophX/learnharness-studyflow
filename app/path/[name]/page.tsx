import { LearningPathView } from "@/components/learning-path";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }) {
	const { name } = await params;
	return { title: `Path to ${decodeURIComponent(name)} · Learning Harness` };
}

export default async function PathPage({ params }: { params: Promise<{ name: string }> }) {
	const { name } = await params;
	return <LearningPathView key={name} name={decodeURIComponent(name)} />;
}
