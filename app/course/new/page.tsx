import { PageFrame } from "@/components/page-frame";
import { CourseSetup } from "@/components/course-setup";
import { listFolders } from "@/src/server";
import { shownCourseName } from "@/src/core/course-name";

export const dynamic = "force-dynamic";
export const metadata = { title: "Set up a course · Learning Harness" };

/**
 * Course setup. Entered from the entry box, a folder page, or StudyFlow's "do it in the study app" link
 * (?course=<code>, which picks the folder tied to that StudyFlow course).
 */
export default async function NewCoursePage({ searchParams }: { searchParams: Promise<{ folder?: string; course?: string; walk?: string }> }) {
	const q = await searchParams;
	const folders = listFolders();
	const code = q.course?.toUpperCase();
	const byCode = code ? folders.find((f) => f.studyflowCourse?.toUpperCase() === code || f.studyflowCode?.toUpperCase() === code) : undefined;
	const initial = [q.folder, byCode?.slug].find((s) => s && folders.some((f) => f.slug === s));
	return (
		<PageFrame title="Set up a course" testid="course-setup-page">
			{/* Keyed by folder: "New course" from a setup page navigates here with another folder, and the old course's progress must not stay on screen. */}
			<CourseSetup key={initial ?? ""} folders={folders.map((f) => ({ slug: f.slug, title: shownCourseName(f) }))} {...(initial ? { initialFolder: initial } : {})} {...(q.walk ? { walk: true } : {})} />
		</PageFrame>
	);
}
