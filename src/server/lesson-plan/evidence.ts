/**
 * The evidence pack (docs/LESSON_ARCHITECTURE.md 3.3), built by code before any model call, in
 * data/runbooks/<course>/<lesson>.evidence/. The planner reads it with `read` and `grep`; the prompt carries only a digest.
 * Dates live in deadlines.md alone (the planner orders and chooses examples by them, and never speaks them).
 *
 *   lesson.json      the module from the course plan, or the topic
 *   learner.md       profile, skill states, open misconceptions
 *   history.md       the last lesson reports of the course
 *   deadlines.md     exam date and the work this lesson supports
 *   material.md      the course's library documents with outlines and the Markdown file to read
 *   local-files.md   the course's files on disk (read only), with text copies in files/
 *   machine.json     the one-time read-only probe
 *   labs.md          the lab library's labs about this lesson (the planner reuses one by id, with no spec)
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";
import type { RunbookEvidence } from "../../core/runbook-validate.ts";
import { formatLastTime } from "../../core/lesson-report.ts";
import { conceptName } from "../../store/concepts.ts";
import { getFolder, getPlan, lessonPrerequisites } from "../../store/folders.ts";
import { getProfile, lessonReports } from "../../store/learner.ts";
import { conceptIndex, learnerModel, type Knowledge } from "../learner-model.ts";
import { workHabits } from "../../core/step-record.ts";
import { retrievedContext } from "../../store/learner-facts.ts";
import { stepRecords } from "../../store/step-records.ts";
import { chatStore } from "../../store/chats.ts";
import { retentionFor } from "../retention.ts";
import { docSections, docTextPath, studyDocs } from "../../store/library.ts";
import { listLabs, readLabMeta } from "../../store/lab-library.ts";
import { inputKey, learnerBand, minutesBucket } from "../../store/runbooks.ts";
import { findCourseRoots, scanCourseFiles } from "./course-files.ts";
import { ensureMachine, machineDigest, type MachineProfile, type Run } from "./machine-probe.ts";
import type { TopicSeed } from "../../core/topic-seed.ts";
import type { ResearchLog } from "./research.ts";
import { onTopicPath, writeTopicEvidence } from "./topic-path.ts";

/** Bump when lesson-plan.md, lab-spec.md or the runbook format change: it is part of every input key, so old runbooks go
 *  stale (lazily). 8: a plan is preparation, not a script (hard parts, `for`, good and poor results, facts; no quotas).
 *  9: the planner sees the lab library (labs.md) and the task card exists, so every earlier plan (all with "labs": []) is written again. */
export const PROMPT_VERSION = 9;
/** The lab kit's version; 0 until the kit exists (P4), when labs are built by the existing demo tool. */
export const KIT_VERSION = 0;

export interface EvidenceRequest {
	course: string;
	/** The course plan's lesson or module id, or `t-<topic-slug>`. */
	lesson: string;
	title: string;
	topic: string;
	/** "exam": the learner asked for a mock exam or re-exam; the plan is an exam-style session, not a lesson on the topic. */
	kind?: "exam";
	blockMinutes?: number;
	/** Where to look for the course's folders on disk (default: Downloads). */
	searchRoots?: string[];
	/** Folders or zips the learner named for this course. */
	extraRoots?: string[];
	/** Test seam for the machine probe. */
	probe?: Run;
	/** An urgent plan for a lesson already under way: what the conversation has covered (history.md "This lesson so far"). */
	soFar?: string;
	/** Where a topic of their own came from (the chat, the passage, the detours): seed.md on the topic path (topic-path.ts). */
	origin?: TopicSeed;
}

export interface EvidencePack {
	dir: string;
	evidence: RunbookEvidence;
	key: string;
	machine: MachineProfile;
	skillIds?: Set<string>;
	blockMinutes: number;
	/** The lesson's prerequisites that learner.md shows with no evidence: V11 wants the opening or s1 to probe some of them. */
	unprobed: string[];
	/** Ids of the library labs listed in labs.md: a plan may reuse them without a spec. */
	labLibrary: ReadonlySet<string>;
	/** A topic of their own (topic-path.ts): the planner also searches and reads the web, and what it finds is logged here and may be cited. */
	research?: ResearchLog;
	/** A short text for the prompt: what the pack holds and where. */
	digest: string;
}

const STOP = new Set(["and", "the", "with", "for", "from", "how", "what", "why", "into", "your", "this", "that", "are", "use", "using", "one", "two"]);
const stems = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9+]+/).filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => w.slice(0, 5)));

/** The library's labs that are about this lesson (a word of the lab's title, concepts or form is a word of the lesson), best first. Never throws. */
export function relevantLabs(lessonText: string): { id: string; title: string; concepts: string[]; form: string; version: number; score: number; notes?: string }[] {
	try {
		const want = stems(lessonText);
		return listLabs().map((l) => {
			const have = stems(`${l.title} ${l.concepts.join(" ")}`);
			const formWords = stems(l.form);
			let score = 0;
			for (const w of have) if (want.has(w)) score += 2;
			for (const w of formWords) if (want.has(w)) score += 1;
			return { id: l.id, title: l.title, concepts: l.concepts, form: l.form, version: l.version, score, notes: readLabMeta(l.id)?.notes };
		}).filter((l) => l.score >= 2 && readLabMeta(l.id)?.truthPassed !== false).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 5);
	} catch { return []; }
}

export const evidenceDir = (course: string, lesson: string) => path.join(PATHS.data, "runbooks", course, `${lesson}.evidence`);

const clip = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`);
const write = (dir: string, name: string, text: string) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text.endsWith("\n") ? text : `${text}\n`); };
const URL_RE = /https?:\/\/[^\s)<>"'`\]]+/g;
const COMMAND_RE = /^\s*(?:\$\s+)?((?:make|cmake|g\+\+|clang\+\+|python3?|ros2|colcon|source|\.\/)[^\n]{0,110})$/gm;
/** Read-only ROS 2 introspection a runbook may point at when the machine has ROS 2. */
const ROS_COMMANDS = ["ros2 topic list", "ros2 topic echo", "ros2 topic info", "ros2 node list", "ros2 node info", "ros2 run", "ros2 doctor"];

/** `make <target>` for each target a Makefile text defines. */
function makeTargets(text: string): string[] {
	return [...text.matchAll(/^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?!=)/gm)].map((m) => `make ${m[1]}`).filter((c) => !/make \.PHONY/i.test(c));
}

/** A file's path as the planner may cite it: as listed, with forward slashes, relative to its root, and root-folder relative. */
function pathForms(display: string, roots: readonly string[]): string[] {
	const fwd = display.replace(/[\\]/g, "/");
	const out = [display, fwd];
	for (const r of roots) {
		const rel = path.relative(r, display);
		if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) { const f = rel.replace(/[\\]/g, "/"); out.push(f, `${path.basename(r)}/${f}`); }
	}
	return out;
}

export async function buildEvidence(req: EvidenceRequest): Promise<EvidencePack> {
	const dir = evidenceDir(req.course, req.lesson);
	fs.rmSync(dir, { recursive: true, force: true });
	fs.mkdirSync(dir, { recursive: true });
	const blockMinutes = req.blockMinutes ?? 45;
	const folder = getFolder(req.course);
	const plan = getPlan(req.course);
	const mod = plan?.modules.find((m) => m.id === req.lesson || m.lessons?.some((l) => l.id === req.lesson));
	const lessonOfPlan = mod?.lessons?.find((l) => l.id === req.lesson);
	const skills = mod ? mod.skills.filter((s) => !lessonOfPlan || lessonOfPlan.skills.includes(s.id)) : [];
	const skillIds = plan ? new Set(plan.modules.flatMap((m) => m.skills.map((s) => s.id))) : undefined;

	write(dir, "lesson.json", JSON.stringify({ course: req.course, courseTitle: folder?.title ?? req.course, lesson: req.lesson, title: req.title, topic: req.topic, ...(req.kind ? { kind: req.kind } : {}), ...(mod ? { module: { ...mod, skills } } : { note: "No course plan: skills are concept names, taken from the topic and the material." }) }, null, 1));

	// What the app knows of each skill, from every course, check, lesson and pass (server/learner-model.ts): the level comes from
	// judged answers only, so a claim never pitches a lesson as known, and what another course or the check showed is not asked again.
	const model = learnerModel({ sessions: chatStore.listChats() });
	const wanted = skills.map((s) => s.id);
	const shownLine = (k: Knowledge) => `${k.level}${k.shown ? `, p=${k.shown.p.toFixed(2)}` : ""}: ${clip(k.why, 200)}`;
	const stateLines = wanted.map((id) => `- ${id}: ${shownLine(model.unit(req.course, id))}`);
	// How the course plan is fitted to them (core/plan-fit.ts): the plan stays; each lesson adapts from this and the states above.
	const fit = plan?.fit;
	const fitLines = !plan || plan.kind === "deep-dive" ? [] : fit?.by === "check"
		? ["# From the course check (the plan is fitted to it; adapt this lesson to what they showed since)",
			...(skills.length && skills.every((s) => fit.held?.includes(s.id)) ? ["They showed they hold this lesson's skills: a short check that they still do, then move on."] : []),
			...skills.filter((s) => fit.shaky?.includes(s.id)).map((s) => `- shaky in the check: ${s.id} (${s.statement})`),
			...(mod?.brief.misconceptions.filter((x) => x.startsWith("From the check:")) ?? []).map((x) => `- ${x}`),
			...(fit.start && mod && fit.start !== mod.id ? [`The teaching starts at ${fit.start}; this module comes ${plan.modules.findIndex((m) => m.id === mod.id) < plan.modules.findIndex((m) => m.id === fit.start) ? "before it, and they hold it" : "after it"}.`] : [])]
		: ["# The plan is not fitted to them yet", "It was made without a check of what they know. Find their level from how they engage in the first steps (never a self-rating) and pitch the rest of the lesson from that."];
	const issues = (plan ? plan.modules.flatMap((m) => m.skills.map((sk) => sk.id)) : wanted).flatMap((id) => model.unit(req.course, id).issues.map((i) => ({ ...i, skill: id }))).slice(0, 12);
	const issueText = (i: unknown) => String((i as { text?: string }).text ?? "");
	// Prerequisites with no evidence (the plan's skills the module's skills require, else the lesson's prerequisite concepts), and what they claimed without showing.
	const allSkills = plan ? plan.modules.flatMap((m) => m.skills) : [];
	const own = new Set(skills.map((s) => s.id));
	const prereqs = new Map<string, { id: string; name: string; fold: string; unit: string }>();
	for (const sk of skills) for (const r of sk.requires) if (!own.has(r)) { const q = allSkills.find((x) => x.id === r); if (q) prereqs.set(r, { id: r, name: q.statement, fold: req.course, unit: r }); }
	for (const c of lessonPrerequisites(req.course, req.lesson)) { const u = conceptName(c); prereqs.set(u, { id: u, name: u, fold: "@concept", unit: u }); }
	const known = [...prereqs.values()].map((p) => ({ p, k: p.fold === "@concept" ? model.about([p.unit], req.course)[0]! : model.unit(req.course, p.unit) }));
	const unprobed = known.filter(({ k }) => k.ask === "yes").map(({ p }) => p.id);
	const held = known.filter(({ k }) => k.level === "solid" || k.level === "familiar");
	const claimed = model.claimedNotShown({ folder: req.course, concepts: [...skills.flatMap((s) => s.concepts ?? []), ...[...prereqs.values()].map((p) => p.name)] }, 3);
	// What the planner shares with the State block (Appendix A): what they said or showed (ranked for this lesson, dated),
	// how they work (from their closed steps), and what is slipping. All read-only and guarded: a plan never waits on them.
	const said = (() => { try { return retrievedContext({ title: req.title, folder: req.course }, new Date(), undefined, "", 1400); } catch { return ""; } })();
	const habits = (() => { try { return workHabits(stepRecords({})); } catch { return []; } })();
	const due = (() => {
		try { return retentionFor(conceptIndex(chatStore.listChats()), new Date()).due.slice(0, 5).map((i) => `- ${i.name}${i.need ? ` (needed for ${i.need.what}, ${i.need.date})` : ""}`); } catch { return []; }
	})();
	write(dir, "learner.md", [
		"# Profile (their words and preferences)", clip(getProfile(), 3500), "",
		"# Skill states for this lesson", ...(stateLines.length ? stateLines : ["- none recorded for this course yet"]), "",
		...(fitLines.length ? [...fitLines, ""] : []),
		"# Open misconceptions and gaps", ...(issues.length ? issues.map((i) => `- [${i.skill}] ${clip(issueText(i), 200)}`) : ["- none"]), "",
		"# Prerequisites already shown (in this course, its check, another course or a pass): build on them, never probe them", ...(held.length ? held.map(({ p, k }) => `- ${p.id}: ${k.level}, ${clip(k.why, 160)}`) : ["- none"]), "",
		"# Prerequisites with no evidence anywhere (tag up to three items of the opening or step 1 with probes: [id]; never ask about them as a quiz)", ...(unprobed.length ? unprobed.map((u) => `- ${u}`) : ["- none"]), "",
		"# Claimed to know, never shown (one item each, inside the step that uses it, never more than one per step)", ...(claimed.length ? claimed.map((c) => `- ${c}`) : ["- none"]),
		...(said ? ["", said] : []),
		...(habits.length ? ["", "# How they work (from their closed steps)", ...habits] : []),
		...(due.length ? ["", "# Slipping, due to come back (bring one into a step that can use it; never a quiz)", ...due] : []),
	].join("\n"));

	const reports = lessonReports().filter((r) => r.folder === req.course).slice(-3);
	const earlier = reports.length ? reports.map((r) => `- ${formatLastTime(r)}`).join("\n") : "No earlier lessons in this course: this is the first.";
	write(dir, "history.md", req.soFar?.trim() ? [earlier, "", "# This lesson so far (urgent plan: the teacher is already teaching; list the steps this already covered in `covered`, and write the rest)", req.soFar.trim()].join("\n") : earlier);

	write(dir, "deadlines.md", ["# For ordering and for choosing examples. NEVER say any of this in the lesson.", folder?.examDate ? `Exam: ${folder.examDate}.` : "No exam date known.", ...(mod?.supports.length ? ["Work this lesson supports:", ...mod.supports.map((s) => `- ${s.assignment}`)] : [])].join("\n"));

	const docs = studyDocs(req.course);
	write(dir, "material.md", docs.length ? docs.map((d) => [`## ${d.title} (id ${d.id}, ${d.role ?? "document"}, ${d.words} words)`, `Read: ${docTextPath(d.id)}`, "Outline:", ...docSections(d.id).slice(0, 40).map((s) => `- ${clip(s.title ?? "", 90)}`)].join("\n")).join("\n\n") : "The library holds no document for this course.");

	const roots = findCourseRoots(docs.map((d) => d.fileName ?? d.title), req.searchRoots, req.extraRoots);
	const scan = scanCourseFiles(roots, `${req.topic} ${req.title}`);
	const textCopy = new Map(scan.texts.map((t, i) => [t.display, `files/${String(i + 1).padStart(2, "0")}-${path.posix.basename((t.inner ?? t.display).replace(/\\/g, "/")).replace(/[^\w.-]+/g, "_")}`]));
	for (const t of scan.texts) write(dir, textCopy.get(t.display)!, t.text);
	write(dir, "local-files.md", scan.roots.length
		? ["# The course's files on the learner's disk (read only: never write, never run them)", `Roots: ${scan.roots.join("; ")}`, "A line with an arrow names a text copy you can read from the evidence folder; the others are only listed.", "", ...scan.entries.map((e) => `${e.display} (${e.size} bytes)${textCopy.has(e.display) ? ` -> ${textCopy.get(e.display)}` : ""}`), ...(scan.truncated ? ["[list cut]"] : [])].join("\n")
		: "No folder of this course was found on the learner's disk.");

	const machine = await ensureMachine(req.probe);
	write(dir, "machine.json", JSON.stringify(machine, null, 1));

	// The lab library: a lab built for an earlier plan is reused by id, with no spec and no build. The courses' own words (title, topic, skill concepts) pick the relevant ones.
	const labs = relevantLabs([folder?.title, req.title, req.topic, ...skills.flatMap((s) => [s.statement, ...(s.concepts ?? [])])].filter(Boolean).join(" "));
	const labTotal = (() => { try { return listLabs().length; } catch { return 0; } })();
	write(dir, "labs.md", labs.length
		? ["# Labs already built that fit this lesson (the learner presses, cuts a link, bets and watches)", "Reuse one by listing { \"id\", \"for\", \"whyNotText\", \"scenarios\": [] } in `labs` with NO spec, and show it from the opening or a step. A lab here shows the real mechanism; use it where this idea moves or changes with a number, and say in whyNotText what driving it shows that words cannot.", "",
			...labs.flatMap((l) => [`## ${l.title} (id ${l.id}, v${l.version})`, `Concepts: ${l.concepts.join(", ")}`, `What it is: ${l.form}`, ...(l.notes ? [`Builder's notes: ${clip(l.notes, 300)}`] : []), ""]),
			...(labTotal > labs.length ? [`(${labTotal - labs.length} other lab${labTotal - labs.length === 1 ? "" : "s"} in the library are about other topics.)`] : [])].join("\n")
		: `No lab in the library fits this lesson yet${labTotal ? ` (${labTotal} exist, about other topics)` : ""}. A new lab needs a full spec.`);

	// V9: everything a runbook may point at.
	// The topic path: where it came from, their own projects, and a research pass (topic-path.ts). A real course's lesson keeps its material.
	const urls: string[] = [];
	const topical = req.kind !== "exam" && onTopicPath(req.course, folder, plan) ? writeTopicEvidence(dir, { topic: req.topic, title: req.title, ...(req.origin ? { origin: req.origin } : {}) }, plan, urls) : undefined;

	const allText = scan.texts.map((t) => t.text).join("\n");
	const commands = new Set<string>();
	for (const t of scan.texts) if (/(^|[\\/])makefile$/i.test(t.inner ?? t.display)) for (const c of makeTargets(t.text)) commands.add(c);
	for (const m of allText.matchAll(COMMAND_RE)) commands.add(m[1]!.trim());
	for (const [tool, found] of Object.entries(machine.tools)) if (found) commands.add(`${tool} --version`);
	if (machine.tools.ros2 || machine.wsl) for (const c of ROS_COMMANDS) commands.add(c);
	const evidence: RunbookEvidence = {
		paths: [...new Set([...scan.entries.flatMap((e) => (e.inner ? [e.display, e.inner] : pathForms(e.display, scan.roots))), ...scan.roots, ...docs.map((d) => docTextPath(d.id)), ...(topical?.paths ?? [])])],
		// One array, shared with the research log: an address a search or a read returns may be cited from then on.
		urls,
		commands: [...commands],
		docs: docs.flatMap((d) => [d.id, d.title]),
	};

	for (const u of new Set([...(allText.match(URL_RE) ?? []), ...(mod ? JSON.stringify(mod).match(URL_RE) ?? [] : []), ...(topical?.key.seed.match(URL_RE) ?? [])])) urls.push(u);

	const key = inputKey({
		promptVersion: PROMPT_VERSION, kitVersion: KIT_VERSION,
		...(mod ? { module: { id: mod.id, skills: skills.map((s) => s.id), brief: mod.brief } } : { topic: req.topic }),
		materialDigest: { docs: docs.map((d) => [d.id, d.updatedAt]), files: scan.entries.length, names: scan.entries.map((e) => e.display).sort().slice(0, 400), labs: labs.map((l) => `${l.id}@${l.version}`) },
		learnerBands: Object.fromEntries(wanted.map((id) => { const k = model.unit(req.course, id); return [id, learnerBand(k.level === "solid" ? 1 : k.shown?.p ?? (k.level === "familiar" ? 0.5 : 0.2))]; })),
		openMisconceptions: issues.map(issueText).filter(Boolean),
		unprobed,
		machineDigest: machineDigest(machine),
		minutesBucket: minutesBucket(blockMinutes),
		...(topical ? { topicPath: topical.key } : {}),
	});

	const digest = [
		`Evidence folder: ${dir}`,
		"Files: lesson.json, learner.md, history.md, deadlines.md, material.md, local-files.md, machine.json, labs.md, and files/ (text copies of the course's code and scripts).",
		`Course: ${folder?.title ?? req.course}. Lesson: ${req.title} (${req.lesson}). Topic: ${req.topic}.${req.kind === "exam" ? " Kind: exam (the learner asked for a mock exam or re-exam)." : ""}`,
		`Library documents: ${docs.length}. Course files on disk: ${scan.entries.length}${scan.roots.length ? "" : " (no folder found)"}, ${scan.texts.length} readable as text.`,
		`Labs in the library that fit: ${labs.length ? labs.map((l) => `${l.title} (${l.id})`).join("; ") : "none"}. Read labs.md before you decide the form of any step.`,
		`Machine: ${Object.entries(machine.tools).filter(([, v]) => v).map(([k]) => k).join(", ") || "no build tools found"}${machine.wsl ? ", WSL" : ""}.`,
		`The block is ${blockMinutes} minutes (minutes.core must fit it).`,
		...(topical ? ["", ...topical.digest] : []),
	].join("\n");
	return { dir, evidence, key, machine, ...(skillIds ? { skillIds } : {}), blockMinutes, unprobed, labLibrary: new Set(labs.map((l) => l.id)), ...(topical ? { research: topical.research } : {}), digest };
}
