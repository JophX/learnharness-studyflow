"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { ReadAloudButton } from "@/components/read-aloud";

/**
 * A note: Markdown the learner writes or dictates, in a folder. It is a
 * document like any other: read aloud, concepts marked, linked to the rest.
 */
export function NoteEditor({ folder, id, initialTitle = "", initialText = "", onSaved }: {
	folder: string;
	id?: string;
	initialTitle?: string;
	initialText?: string;
	onSaved?: (id: string) => void;
}) {
	const router = useRouter();
	const [title, setTitle] = useState(initialTitle);
	const [text, setText] = useState(initialText);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const textRef = useRef(text);
	textRef.current = text;
	const area = useRef<HTMLTextAreaElement | null>(null);
	const dictation = useDictation({
		append: (t) => setText((cur) => {
			// Dictation lands where the cursor is, not only at the end.
			const el = area.current;
			if (el && el.selectionStart !== undefined && el.selectionStart < cur.length) {
				const at = el.selectionStart;
				const before = cur.slice(0, at), after = cur.slice(at);
				const joined = joinDictation(before, t);
				return joined + (after && !/^\s/.test(after) ? " " : "") + after;
			}
			return joinDictation(cur, t);
		}),
	});
	const save = async () => {
		if (dictation.active) await dictation.finish();
		setSaving(true);
		setError(null);
		const res = await fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, folder, title: title || "Untitled note", text: textRef.current }) });
		const body = (await res.json()) as { doc?: { id: string }; error?: string };
		setSaving(false);
		if (!res.ok || !body.doc) { setError(body.error ?? "Could not save."); return; }
		if (onSaved) onSaved(body.doc.id);
		else router.push(`/doc/${body.doc.id}`);
	};
	return (
		<div className="mx-auto flex w-full max-w-[44rem] flex-col gap-3 px-6 pb-24 pt-6" data-testid="note-editor">
			<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" className="lh-input bg-transparent font-prose text-2xl font-semibold outline-none" data-testid="note-title" />
			<textarea
				ref={area}
				value={text}
				onChange={(e) => setText(e.target.value)}
				rows={18}
				placeholder={"Write, or press Dictate and talk. Markdown works: # headings, - lists, **bold** for a key term."}
				className="lh-input min-h-[50vh] w-full resize-y rounded-lg border bg-background px-3 py-2 font-prose text-[1.02rem] leading-relaxed outline-none focus:border-foreground/40"
				data-testid="note-text"
			/>
			<div className="flex flex-wrap items-center gap-2">
				<div className="min-w-[14rem] flex-1"><DictationBar dictation={dictation} /></div>
				<ReadAloudButton chunks={text.split(/\n{2,}/).map((t, i) => ({ id: String(i), text: t }))} lang="auto" label="Read the note aloud" />
				<button type="button" disabled={saving || (!id && !title.trim() && !text.trim())} onClick={() => void save()} className="rounded bg-foreground px-3 py-1 text-sm text-background disabled:opacity-50" data-testid="note-save">{saving ? "Saving…" : "Save note"}</button>
			</div>
			{error && <p className="text-sm text-destructive">{error}</p>}
		</div>
	);
}
