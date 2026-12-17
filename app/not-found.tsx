import Link from "next/link";
import { Button } from "@/components/ui/button";

/** A document, folder or page that is not here (deleted, or an old link): say so, and offer the way on. */
export default function NotFound() {
	return (
		<div className="flex h-dvh flex-col items-center justify-center gap-3 px-6 text-center" data-testid="not-found">
			<h1 className="font-prose text-2xl">This page is not here.</h1>
			<p className="max-w-md text-sm text-muted-foreground">The document or folder may have been deleted or renamed, or the link is old.</p>
			<div className="flex gap-2">
				<Button asChild variant="outline" size="sm"><Link href="/today">Today</Link></Button>
				<Button asChild variant="outline" size="sm"><Link href="/search">Search your documents</Link></Button>
			</div>
		</div>
	);
}
