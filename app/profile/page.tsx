"use client";
import { useEffect, useRef, useState } from "react";
import { PageFrame } from "@/components/page-frame";
import { okJson } from "@/lib/ok-json";
import { nameCourseCodes, type CodeRule } from "@/src/core/course-name";
import { plainWhen } from "@/src/core/when";
import { useAskTeacher } from "@/components/concept-panel";
import { cn } from "@/lib/utils";

type Pref = { key: string; text: string };
type Recent = { id: string; at: string; title: string; digest: string };
type Learned = { id: string; text: string; at: string; mine: boolean };
type KnownIdea = { id: string; name: string; level: "solid" | "familiar" | "claim" | "unknown"; levelWords: string; why: string; asks: string; check: string };
type KnownCourse = { slug?: string; title: string; ideas: KnownIdea[]; quiet: number };

/** The level's dot, in the Concepts page's colors: solid gold, familiar blue, only said an outline, unknown a faint outline. */
const LEVEL_DOT: Record<KnownIdea["level"], string> = {
	solid: "bg-know-solid",
	familiar: "bg-know-learning",
	claim: "ring-1 ring-inset ring-know-none",
	unknown: "ring-1 ring-inset ring-muted-foreground/40",
};
const SHOWN_AT_FIRST = 8;
const sentence = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** "What the app thinks you know": per course and idea, the level, the plain why and what it will ask. "That's wrong" opens a short check in chat. */
function KnownSection({ courses }: { courses: KnownCourse[] }) {
	const { ask, busy } = useAskTeacher();
	const [open, setOpen] = useState<Record<string, boolean>>({});
	const hover = "transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100";
	return (
		<section aria-label="What the app thinks you know" data-testid="profile-known">
			<div className="lh-section-head"><h2 className="lh-label">What the app thinks you know</h2></div>
			<p className="lh-sub mb-2">Solid means you showed it in answers the app judged. Only said means you told it so and it has not seen it yet. If something is wrong, say so: the tutor checks it with a question or two.</p>
			<div className="flex flex-col gap-6">
				{courses.map((c) => {
					const key = c.slug ?? c.title;
					const all = open[key] === true;
					const shown = all ? c.ideas : c.ideas.slice(0, SHOWN_AT_FIRST);
					const solid = c.ideas.filter((i) => i.level === "solid").length;
					return (
						<div key={key} data-testid="profile-known-course">
							<div className="flex items-baseline gap-3">
								<h3 className="font-display text-[21px] leading-snug">{c.title}</h3>
								<span className="lh-aside">{solid ? `${solid} solid` : "nothing solid yet"}{c.quiet ? `, ${c.quiet} not shown yet` : ""}</span>
							</div>
							{c.ideas.length === 0 ? (
								<p className="lh-sub mt-1">Nothing on record yet. It learns this from your answers in lessons and the course check.</p>
							) : (
								<ul className="lh-rows mt-2">
									{shown.map((i) => (
										<li key={i.id} className="group flex items-baseline gap-4 py-3" data-testid="profile-known-idea" data-level={i.level}>
											<span aria-hidden className={cn("relative top-[1px] inline-block size-2 shrink-0 rounded-full", LEVEL_DOT[i.level])} />
											<div className="min-w-0 flex-1">
												<p className="text-base leading-relaxed"><span className="font-medium">{i.name}</span><span className="lh-sub ml-2">{i.levelWords}</span></p>
												<p className="lh-sub">{sentence(i.why)}. {i.asks}</p>
											</div>
											<button type="button" disabled={busy} onClick={() => ask({ title: i.check, displayTitle: `Check: ${i.name}`, ...(c.slug ? { folder: c.slug } : {}) })} className={`lh-quiet shrink-0 ${hover}`} data-testid="profile-known-wrong">That&apos;s wrong</button>
										</li>
									))}
								</ul>
							)}
							{c.ideas.length > SHOWN_AT_FIRST && (
								<button type="button" className="lh-quiet mt-2" onClick={() => setOpen((o) => ({ ...o, [key]: !all }))}>{all ? "Show fewer" : `Show all ${c.ideas.length}`}</button>
							)}
						</div>
					);
				})}
			</div>
		</section>
	);
}

/** The student's memory as readable notes: what the teacher and the companion remember about them. Edit, remove or add. */
export default function ProfilePage() {
	const [notes, setNotes] = useState<string[] | null>(null);
	const [prefs, setPrefs] = useState<Pref[]>([]);
	const [recent, setRecent] = useState<Recent[]>([]);
	const [learned, setLearned] = useState<Learned[]>([]);
	const [known, setKnown] = useState<KnownCourse[]>([]);
	const [rules, setRules] = useState<CodeRule[]>([]);
	const shown = (t: string) => nameCourseCodes(t, rules);
	const [editing, setEditing] = useState<number | null>(null);
	const [draft, setDraft] = useState("");
	const [adding, setAdding] = useState("");
	const [msg, setMsg] = useState("");
	const addRef = useRef<HTMLInputElement>(null);

	const [loadFailed, setLoadFailed] = useState(false);
	const load = () => {
		setLoadFailed(false);
		fetch("/api/profile", { cache: "no-store" }).then(okJson).then((d) => { setNotes(d.notes ?? []); setPrefs(d.preferences ?? []); setRecent(d.recent ?? []); setLearned(d.learned ?? []); setKnown(d.known ?? []); setRules(d.courses ?? []); })
			.catch(() => setLoadFailed(true));
	};
	useEffect(load, []);

	async function save(next: string[], done: string) {
		const r = await fetch("/api/profile", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ notes: next }) });
		const d = await r.json().catch(() => ({}));
		if (!r.ok) { setMsg(d.error ?? "Could not save."); return false; }
		setNotes(d.notes ?? next);
		setMsg(done);
		return true;
	}
	async function clearPref(key: string) {
		const r = await fetch("/api/profile", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ clearPreference: key }) });
		const d = await r.json().catch(() => ({}));
		if (r.ok) { setPrefs(d.preferences ?? []); setMsg("Back to the usual."); }
	}

	async function forgetRecent(id: string) {
		const r = await fetch("/api/profile", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ forgetRecent: id }) });
		const d = await r.json().catch(() => ({}));
		if (r.ok) { setRecent(d.recent ?? []); setMsg("Forgotten."); }
	}

	async function forgetFact(id: string) {
		const r = await fetch("/api/profile", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ forgetFact: id }) });
		const d = await r.json().catch(() => ({}));
		if (r.ok) { setLearned(d.learned ?? []); setMsg("Forgotten."); }
	}

	const list = notes ?? [];
	const hover = "transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100";
	return (
		<PageFrame
			title="Profile"
			subtitle="What the tutor remembers about you. It is read before every chat. Tell it in any chat to remember or forget something, or change it here."
			testid="profile-view"
		>
			<div className="flex flex-col gap-10">
				{prefs.length > 0 && (
					<section aria-label="How the tutor works with you" data-testid="profile-prefs">
						<div className="lh-section-head"><h2 className="lh-label">How the tutor works with you</h2></div>
						<ul className="lh-rows">
							<li className="flex flex-wrap gap-x-6 gap-y-1.5 py-3">
								{prefs.map((p) => (
									<span key={p.key} className="lh-copy">
										{p.text}
										<button type="button" aria-label={`Stop: ${p.text}`} onClick={() => clearPref(p.key)} className="lh-quiet ml-2">Stop</button>
									</span>
								))}
							</li>
						</ul>
					</section>
				)}
				<section aria-label="Notes">
					<div className="lh-section-head">
						<h2 className="lh-label">Notes</h2>
						{notes !== null && list.length > 0 && <span className="lh-aside">{list.length} {list.length === 1 ? "note" : "notes"}</span>}
					</div>
					{notes === null ? (loadFailed ? (
						<p role="alert" className="flex items-center gap-4 text-[15px] text-muted-foreground" data-testid="profile-load-failed">This could not be loaded. <button type="button" onClick={load} className="lh-act" data-testid="profile-retry">Try again</button></p>
					) : <p className="text-[15px] text-muted-foreground">Loading…</p>) : list.length === 0 ? (
						<p className="text-[15.5px] text-muted-foreground" data-testid="profile-empty">Nothing yet. As you study, the tutor keeps short notes here about what helps you, and you can add your own.</p>
					) : (
						<ul className="lh-rows" data-testid="profile-notes">
							{list.map((n, i) => (
								<li key={i} className="group flex items-baseline gap-4 py-3" data-testid="profile-note">
									{editing === i ? (
										<>
											<textarea autoFocus rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); }} className="lh-box min-w-0 flex-1 resize-y px-3 py-2 text-base outline-none" />
											<button type="button" className="lh-act" onClick={async () => { if (draft.trim() && await save(list.map((x, j) => (j === i ? draft.trim() : x)), "Saved.")) setEditing(null); }}>Save</button>
											<button type="button" className="lh-quiet" onClick={() => setEditing(null)}>Cancel</button>
										</>
									) : (
										<>
											<p className="min-w-0 flex-1 text-base leading-relaxed">{shown(n)}</p>
											<div className={`flex shrink-0 gap-4 ${hover}`}>
												<button type="button" className="lh-act text-[14px]" onClick={() => { setEditing(i); setDraft(n); }}>Edit</button>
												<button type="button" className="lh-quiet" onClick={() => save(list.filter((_, j) => j !== i), "Forgotten.")}>Forget</button>
											</div>
										</>
									)}
								</li>
							))}
						</ul>
					)}
					{notes !== null && <form className="lh-box mt-4 flex h-[50px] items-center gap-2.5 rounded-2xl pl-[18px] pr-2" onSubmit={async (e) => { e.preventDefault(); const t = adding.trim(); if (t && await save([...list, t], "Remembered.")) { setAdding(""); addRef.current?.focus(); } }}>
						<input ref={addRef} value={adding} onChange={(e) => { setAdding(e.target.value); setMsg(""); }} data-testid="profile-add" placeholder="Something the tutor should know about you" className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
						<button type="submit" disabled={!adding.trim()} title="Type what to remember first" className={`h-[34px] rounded-[9px] px-3.5 text-[14.5px] ${adding.trim() ? "text-foreground hover:bg-accent" : "text-muted-foreground/60"}`}>Remember</button>
					</form>}
				</section>
				{known.length > 0 && <KnownSection courses={known} />}
				{recent.length > 0 && (
					<section aria-label="Lately" data-testid="profile-recent">
						<div className="lh-section-head"><h2 className="lh-label">Lately</h2></div>
						<ul className="lh-rows">
							{recent.map((r) => (
								<li key={r.id} className="group flex items-baseline gap-4 py-3" data-testid="profile-recent-item">
									<div className="min-w-0 flex-1">
										<p className="lh-sub">{plainWhen(r.at)}, {shown(r.title)}</p>
										<p className="text-base leading-relaxed">{shown(r.digest)}</p>
									</div>
									<button type="button" onClick={() => forgetRecent(r.id)} className={`lh-quiet shrink-0 ${hover}`}>Forget</button>
								</li>
							))}
						</ul>
					</section>
				)}
				{learned.length > 0 && (
					<details data-testid="profile-learned">
						<summary className="lh-label cursor-pointer hover:text-foreground">Picked up from your chats ({learned.length})</summary>
						<p className="lh-sub mt-2">Only the few that fit a chat are shown to the tutor each time. Forget any that are wrong.</p>
						<ul className="lh-rows mt-2">
							{learned.map((l) => (
								<li key={l.id} className="group flex items-baseline gap-4 py-3" data-testid="profile-learned-item">
									<p className="min-w-0 flex-1 text-base leading-relaxed">{shown(l.text)}</p>
									<button type="button" onClick={() => forgetFact(l.id)} className={`lh-quiet shrink-0 ${hover}`}>Forget</button>
								</li>
							))}
						</ul>
					</details>
				)}
				<span role="status" className="lh-sub empty:hidden">{msg}</span>
			</div>
		</PageFrame>
	);
}
