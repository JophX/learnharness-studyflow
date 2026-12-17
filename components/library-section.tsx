"use client";

import { Button } from "@/components/ui/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRightIcon, FileTextIcon, NotebookPenIcon, PresentationIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { useServerEvent } from "@/components/server-events";
import { MoreMenu, type MoreItem } from "@/components/more-menu";
import { SidebarToggle } from "@/components/sidebar";
import { NoteEditor } from "@/components/note-editor";
import { cn } from "@/lib/utils";
import type { FolderSummary, LibraryDoc } from "@/src/core";
import { filesFromDrop, filesFromInput, postUpload, type PickedFile, type UploadProgress } from "@/components/upload-files";
import { readableDocTitle } from "@/src/core/doc-title";
import { DOC_ROLES, ROLE_LABEL, type DocRole } from "@/src/core/doc-role";
import { failAction } from "@/components/action-notice";
import { sortAskWanted } from "@/src/core/material-receipt";

const ACCEPT = ".pdf,.pptx,.docx,.md,.markdown,.txt,.html,.htm,.tex,.csv,.py,.m,.zip";
const KIND_ICON = { pdf: FileTextIcon, pptx: PresentationIcon, docx: FileTextIcon, md: FileTextIcon, txt: FileTextIcon, html: FileTextIcon, note: NotebookPenIcon } as const;

type Suggestion = { id: string; title: string; from: DocRole; to: DocRole; why: string };

export function useFolderDocs(folder: string) {
	const [docs, setDocs] = useState<LibraryDoc[]>([]);
	const [loaded, setLoaded] = useState(false);
	const load = useCallback(async () => {
		const res = await fetch(`/api/library?folder=${encodeURIComponent(folder)}`, { cache: "no-store" });
		if (res.ok) { setDocs(((await res.json()) as { docs: LibraryDoc[] }).docs); setLoaded(true); }
	}, [folder]);
	useEffect(() => void load(), [load]);
	useServerEvent("chats-changed", () => void load());
	return { docs, loaded, reload: load };
}

/** Upload files (or a picked or dropped folder, or a .zip) into a folder; returns the report lines. */
export async function uploadFiles(folder: string, items: readonly PickedFile[], onProgress?: (p: UploadProgress) => void): Promise<string[]> {
	return (await postUpload({ folder }, items, { onProgress })).lines;
}

/** The folder's documents and notes: drop files on it, open one to read, write a note. */
export function LibrarySection({ folder }: { folder: FolderSummary }) {
	const router = useRouter();
	const { docs, reload } = useFolderDocs(folder.slug);
	const [over, setOver] = useState(false);
	const [busy, setBusy] = useState(false);
	const [report, setReport] = useState<string[]>([]);
	/** The material pipeline's state for this course: while it sorts (or has stopped, with its own retry) the files box does not ask the learner to sort. */
	const [receipts, setReceipts] = useState<{ next: { kind: "working" | "failed" | "create-plan" | "confirm-plan" | "refresh-plan" | "nothing" } }[] | null>(null);
	const [suggest, setSuggest] = useState<Suggestion[]>([]);
	const [progress, setProgress] = useState<UploadProgress | null>(null);
	const input = useRef<HTMLInputElement | null>(null);
	const folderInput = useRef<HTMLInputElement | null>(null);
	const upload = async (files: PickedFile[]) => {
		if (!files.length) return;
		setBusy(true);
		setReport([`Reading ${files.length} file${files.length === 1 ? "" : "s"}…`]);
		setReport(await uploadFiles(folder.slug, files, (p) => setProgress(p)));
		setProgress(null);
		setBusy(false);
		void reload();
	};
	const loadReceipts = useCallback(async () => {
		try {
			const r = await fetch(`/api/course-offers?folder=${encodeURIComponent(folder.slug)}`, { cache: "no-store" });
			if (r.ok) setReceipts(((await r.json()) as { receipts?: { next: { kind: "working" } }[] }).receipts ?? []);
		} catch { /* the ask stays hidden until a look succeeds */ }
	}, [folder.slug]);
	useEffect(() => void loadReceipts(), [loadReceipts]);
	useServerEvent("chats-changed", () => void loadReceipts());
	const sorting = receipts?.some((r) => r.next.kind === "working") ?? false;
	useEffect(() => {
		if (!sorting) return;
		const t = setInterval(() => void loadReceipts(), 3000);
		return () => clearInterval(t);
	}, [sorting, loadReceipts]);
	const [pasting, setPasting] = useState(false);
	const [pasteTitle, setPasteTitle] = useState("");
	const [pasteText, setPasteText] = useState("");
	const paste = async () => {
		setBusy(true);
		let res: Response | null = null;
		try { res = await fetch("/api/library/paste", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: folder.slug, title: pasteTitle, text: pasteText }) }); } catch (err) { console.error("paste failed:", err); }
		const body = (res ? await res.json().catch(() => ({})) : {}) as { doc?: { title: string }; error?: string };
		const failed = !res || !res.ok || Boolean(body.error);
		setReport([failed ? (body.error ?? "Adding the text did not go through. What you pasted is still here. Try again.") : `Added "${body.doc?.title}".`]);
		if (!failed) { setPasting(false); setPasteTitle(""); setPasteText(""); }
		setBusy(false);
		void reload();
	};
	const deepenAll = async () => {
		let res: Response | null = null;
		try { res = await fetch(`/api/folders/${folder.slug}/deepen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); } catch (err) { console.error("deepen failed:", err); }
		const body = (res ? await res.json().catch(() => ({})) : {}) as { queued?: number; error?: string };
		if (!res || !res.ok) { setReport([body.error ?? "Reading the documents did not start. Try again."]); return; }
		setReport([body.error ?? `I am reading ${body.queued} document${body.queued === 1 ? "" : "s"}, one at a time (about half a minute each). Links appear as each one finishes.`]);
	};
	const setRole = async (d: LibraryDoc, role: string) => {
		let res: Response | null = null;
		try { res = await fetch(`/api/library/${d.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }) }); } catch (err) { console.error("set type failed:", err); }
		if (!res || !res.ok) failAction(`Setting the type of "${d.title}"`, res);
		void reload();
	};
	const sortRoles = async () => {
		setBusy(true);
		setSuggest([]);
		try {
			const res = await fetch(`/api/folders/${folder.slug}/roles`, { method: "POST" });
			const body = (await res.json().catch(() => ({}))) as { asked?: number; set?: number; kept?: number; left?: { title: string; why: string }[]; suggest?: Suggestion[]; error?: string };
			if (!res.ok && !body.error) setReport(["Sorting the documents did not go through. Try again."]);
			else if (body.error) setReport([body.error]);
			else {
				const lines = [body.asked ? `I placed ${body.set} of ${body.asked} documents with no type. My guesses are marked "?".` : `Nothing to place: all ${body.kept} documents already have a type.`];
				for (const l of body.left ?? []) lines.push(`Still unplaced: ${l.title} (${l.why}). Set its type in the list.`);
				if (body.kept && body.asked) lines.push(`${body.kept} documents already had a type and were left as they are.`);
				if (body.suggest?.length) lines.push("You set these yourself and kept them. Their name or text points elsewhere, change them if you agree:");
				setReport(lines);
				setSuggest(body.suggest ?? []);
			}
		} catch {
			setReport(["Could not reach the app to sort the documents. Try again."]);
		}
		setBusy(false);
		void reload();
	};
	const remove = async (d: LibraryDoc) => {
		if (!window.confirm(`Delete "${d.title}" from the library? The stored copy and its text are removed.`)) return;
		let res: Response | null = null;
		try { res = await fetch(`/api/library/${d.id}`, { method: "DELETE" }); } catch (err) { console.error("delete document failed:", err); }
		if (!res || !res.ok) failAction(`Deleting "${d.title}"`, res);
		void reload();
	};
	const [editing, setEditing] = useState<string | null>(null); // one row's type picker, opened on demand
	const [editAll, setEditAll] = useState(false); // "Edit types": every row shows its picker
	const files = docs.filter((d) => d.kind !== "note");
	const unplaced = files.filter((d) => !d.role).length;
	const groups = groupDocs(docs);
	const fold = docs.length > 8; // a long list opens folded; a short one just shows
	const menu: MoreItem[] = [
		{ label: "Add a folder", onSelect: () => folderInput.current?.click(), disabled: busy, testid: "upload-folder", title: "Pick a whole folder, or choose a .zip with Add files" },
		{ label: "Paste text", onSelect: () => setPasting((p) => !p), disabled: busy, testid: "paste-text" },
		{ label: "New note", onSelect: () => router.push(`/note/new?folder=${folder.slug}`), testid: "new-note" },
		...(docs.some((d) => d.kind !== "note" && !d.deepenedAt) ? [{ label: "Find links to other courses", onSelect: () => void deepenAll(), disabled: busy, testid: "deepen-folder", title: "Reads each document once, names the ideas the text only implies, and proposes links to your other courses. Proposed links stay faint on the concept map until your answers confirm them (uses your Claude login)." }] : []),
		...(files.length ? [
			{ label: "Sort documents", onSelect: () => void sortRoles(), disabled: busy, testid: "sort-roles", title: "Places the documents that have no type, and tells you about any type you set that the name or text disagrees with." },
			{ label: editAll ? "Done editing types" : "Edit types", onSelect: () => setEditAll((v) => !v), testid: "edit-roles" },
		] : []),
	];
	const row = (d: LibraryDoc, leaf: string) => {
		const Icon = KIND_ICON[d.kind] ?? FileTextIcon;
		const picking = editAll || editing === d.id;
		return (
			<li key={d.id} className="group -mx-2 flex items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-accent">
				<Icon className="size-4 shrink-0 text-muted-foreground" />
				<button type="button" onClick={() => router.push(`/doc/${d.id}`)} className="min-w-0 flex-1 truncate text-left font-prose" data-testid="doc-row" title={d.title}>{readableDocTitle(leaf)}</button>
				{d.kind !== "note" && (picking ? (
					<select autoFocus={!editAll} value={d.role ?? ""} onChange={(e) => { setEditing(null); void setRole(d, e.target.value); }} onBlur={() => setEditing(null)} aria-label={`What ${d.title} is`} data-testid="doc-role" className={cn("shrink-0 rounded border bg-transparent px-1 text-xs text-muted-foreground max-sm:max-w-32", !d.role && "border-dashed")}>
						<option value="">No type</option>
						{DOC_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
					</select>
				) : (
					<button type="button" onClick={() => setEditing(d.id)} data-testid="doc-role-label" title={d.role && d.roleReason ? (d.roleBy === "you" ? "You chose this. Click to change." : `Why: ${d.roleReason}. Click to change.`) : "Click to set what this is"} className={cn("shrink-0 rounded px-1 text-xs text-muted-foreground hover:text-foreground max-sm:hidden md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100", !d.role && "opacity-0 focus-visible:opacity-100 group-hover:opacity-100")}>
						{d.role ? `${ROLE_LABEL[d.role]}${d.roleBy === "model" ? " ?" : ""}` : "Set type"}
					</button>
				))}
				<span className="shrink-0 text-xs text-muted-foreground/80">{d.deepenedAt ? "✦ " : ""}{d.kind === "note" ? "note" : `${d.sections} ${d.kind === "pptx" ? "slides" : d.kind === "pdf" ? (d.sections === 1 ? "page" : "pages") : "parts"}`}</span>
				<button type="button" onClick={() => void remove(d)} aria-label={`Delete ${d.title}`} className="rounded p-0.5 text-muted-foreground opacity-0 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100 max-md:opacity-100"><Trash2Icon className="size-3.5" /></button>
			</li>
		);
	};
	return (
		<section
			aria-label="Documents"
			data-testid="folder-documents"
			onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
			onDragLeave={() => setOver(false)}
			onDrop={(e) => { if (e.dataTransfer.files.length || e.dataTransfer.items.length) { e.preventDefault(); e.stopPropagation(); setOver(false); void filesFromDrop(e.dataTransfer).then(upload); } }}
			className={cn("rounded-lg transition-colors", over && "bg-accent/60 outline-dashed outline-2 outline-foreground/30")}
		>
			<div className="mb-1 flex items-center gap-2">
				<h2 className="lh-label">Files</h2>
				<div className="ml-auto flex items-center gap-1.5">
					<Button type="button" disabled={busy} onClick={() => input.current?.click()} variant="quiet" size="xs" className="text-sm" data-testid="upload-docs"><UploadIcon className="size-3.5" />Add files</Button>
					<MoreMenu iconOnly label="More for the material" items={menu} testid="docs-more" />
				</div>
				<input ref={input} type="file" multiple accept={ACCEPT} hidden data-testid="upload-input" onChange={(e) => { void upload(filesFromInput(e.target.files)); e.target.value = ""; }} />
				<input ref={folderInput} type="file" multiple hidden data-testid="upload-folder-input" {...{ webkitdirectory: "" }} onChange={(e) => { void upload(filesFromInput(e.target.files)); e.target.value = ""; }} />
			</div>
			{sortAskWanted(unplaced, receipts) && !busy && (
				<p className="mb-1 text-xs text-muted-foreground" data-testid="unplaced-prompt">
					{unplaced === 1 ? "1 document has" : `${unplaced} documents have`} no type yet. <button type="button" className="underline hover:text-foreground" onClick={() => void sortRoles()}>Sort them</button> so the plan knows which are old exams and slides.
				</p>
			)}
			{report.length > 0 && <ul className="mt-1 text-xs text-muted-foreground" data-testid="upload-report">{report.map((r) => <li key={r}>{r}</li>)}</ul>}
			{suggest.length > 0 && <ul className="mt-1 text-xs" data-testid="role-suggestions">{suggest.map((g) => (
				<li key={g.id} className="flex flex-wrap items-center gap-2 py-0.5"><span className="min-w-0 flex-1 basis-48">{g.title}: {ROLE_LABEL[g.from]}, but {g.why}</span><Button type="button" variant="outline" size="xs" onClick={() => { void setRole({ id: g.id } as LibraryDoc, g.to); setSuggest((x) => x.filter((y) => y.id !== g.id)); }}>Change to {ROLE_LABEL[g.to]}</Button><Button type="button" variant="ghost" size="xs" onClick={() => setSuggest((x) => x.filter((y) => y.id !== g.id))}>Keep mine</Button></li>
			))}</ul>}
			{pasting && (
				<div className="mb-2 flex flex-col gap-1.5 rounded-lg border p-2" data-testid="paste-box">
					<input value={pasteTitle} onChange={(e) => setPasteTitle(e.target.value)} placeholder="Title (for example: Course page, Uppgifter)" className="rounded-md border bg-transparent px-2 py-1 text-sm" />
					<textarea value={pasteText} onChange={(e) => setPasteText(e.target.value)} rows={6} placeholder="Paste text from a web page, an email or a document" className="rounded-md border bg-transparent px-2 py-1 text-sm" />
					<Button type="button" disabled={busy || !pasteText.trim()} onClick={() => void paste()} variant="outline" size="xs" className="self-end" data-testid="paste-add">Add to folder</Button>
				</div>
			)}
			{docs.length === 0 ? (
				<p className="rounded-xl border border-dashed border-rule-strong px-4 py-4 text-sm text-muted-foreground">Drop slides, notes or old exams here. The tutor reads them and teaches from them.</p>
			) : (
				<div data-testid="doc-list">
					{groups.loose.length > 0 && <ul className="flex flex-col">{groups.loose.map((d) => row(d, d.title))}</ul>}
					{groups.named.map((g) => (
						<details key={g.name} open={!fold || undefined} className="group/g" data-testid="doc-group">
							<summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent [&::-webkit-details-marker]:hidden">
								<ChevronRightIcon className="size-3.5 transition-transform group-open/g:rotate-90" />
								<span className="font-medium text-foreground">{g.name}</span>
								<span className="text-xs">{g.docs.length}</span>
							</summary>
							<ul className="flex flex-col pl-3">{g.docs.map((d) => row(d, d.title.slice(g.name.length + 1)))}</ul>
						</details>
					))}
				</div>
			)}
			{progress && <div className="mt-1 text-xs text-muted-foreground" data-testid="upload-progress">
				<div className="truncate">File {progress.index} of {progress.count}: {progress.name} ({Math.round(progress.sent / 1048576)} of {Math.max(1, Math.round(progress.total / 1048576))} MB){progress.sent >= progress.total ? " - sent, reading it now…" : ""}</div>
				<div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.total ? Math.round((progress.sent / progress.total) * 100) : 100} className="mt-0.5 h-1 w-full overflow-hidden rounded bg-muted"><div className="h-full bg-foreground/60" style={{ width: `${progress.total ? (progress.sent / progress.total) * 100 : 100}%` }} /></div>
			</div>}
		</section>
	);
}

/** Documents named "Compendia/Some paper" sit under a "Compendia" group; the rest stay loose. Order within a group is kept. */
export function groupDocs(docs: readonly LibraryDoc[]): { loose: LibraryDoc[]; named: { name: string; docs: LibraryDoc[] }[] } {
	const loose: LibraryDoc[] = [];
	const by = new Map<string, LibraryDoc[]>();
	for (const d of docs) {
		const cut = d.title.indexOf("/");
		if (cut <= 0 || cut === d.title.length - 1) { loose.push(d); continue; }
		const name = d.title.slice(0, cut);
		by.set(name, [...(by.get(name) ?? []), d]);
	}
	return { loose, named: [...by].map(([name, ds]) => ({ name, docs: ds })) };
}

/** /note/new?folder=slug */
export function NewNote() {
	const params = useSearchParams();
	const folder = params.get("folder") ?? "";
	return (
		<div className="flex h-dvh flex-col">
			<header className="lh-drag flex items-center gap-3 px-4 py-3">
				<SidebarToggle />
				<span className="text-xs uppercase tracking-wider text-muted-foreground">New note</span>
			</header>
			<div className="flex-1 overflow-y-auto">{folder ? <NoteEditor folder={folder} /> : <p className="p-8 text-muted-foreground">Open a folder and press New note.</p>}</div>
		</div>
	);
}
