import { notFound } from "next/navigation";
import { FolderView } from "@/components/folder-view";
import { folderTabTitle } from "@/src/core/tab-title";
import { getFolder } from "@/src/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params;
	const folder = /^[a-z0-9-]+$/.test(slug) ? getFolder(slug) : null;
	return { title: folderTabTitle(folder) };
}

export default async function FolderPage({ params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params;
	const folder = /^[a-z0-9-]+$/.test(slug) ? getFolder(slug) : null;
	if (!folder) notFound();
	return <FolderView key={slug} initial={folder} />;
}
