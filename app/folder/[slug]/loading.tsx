import { TopBar } from "@/components/top-bar";
import { SkeletonRows } from "@/components/ui/states";

/** Shown at once while the folder is read, in the page's own frame, so the page is never blank. */
export default function Loading() {
	return (
		<div className="flex min-h-full flex-col" data-testid="folder-loading">
			<TopBar />
			<div className="mx-auto w-full max-w-page flex-1 px-4 pb-16 pt-8 sm:px-8">
				<div className="mb-8 h-8 w-64 animate-pulse rounded bg-accent/60" />
				<div className="grid grid-cols-1 gap-10 3xl:grid-cols-[minmax(0,56rem)_minmax(24rem,1fr)]">
					<div className="rounded-lg border p-5"><SkeletonRows rows={3} label="Loading the course" /></div>
					<div className="rounded-lg border p-5"><SkeletonRows rows={4} label="Loading the checklist" /></div>
				</div>
			</div>
		</div>
	);
}
