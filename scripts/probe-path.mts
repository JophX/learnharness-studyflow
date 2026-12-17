const { learningPath } = await import("../src/server/library.ts");
for (const n of process.argv.slice(2)) {
	const p = learningPath(n);
	if (!p) { console.log(n, "NONE"); continue; }
	console.log(`\n== ${p.target} (${p.targetCourses.join(", ")}): ${p.steps.length} steps, held ${p.held}, courses ${p.courses.join(", ")}`);
	for (const s of p.steps) console.log(`  ${s.name} [${s.state}] ${s.fromOtherCourse ? "FROM OTHER " : ""}{${s.courses.join(",")}} read=${s.read ? `${s.read.docTitle} p${s.read.page ?? "-"}${s.read.defines ? " DEF" : ""}` : "-"} why=${s.why ? `${s.why.for}: ${s.why.how.slice(0, 70)}` : "-"} aka=${s.alsoCalled.join("/")}`);
}

const { studyNext } = await import("../src/server/library.ts");
console.log(JSON.stringify(studyNext(6), null, 1));
process.exit(0);
