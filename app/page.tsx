import { redirect } from "next/navigation";

// "/" is Today: StudyFlow plans the day and Today is where it lands.
// The knowledge graph (the former home) lives at /graph, one click away in the sidebar.
export default function RootPage(): never {
	redirect("/today");
}
