"use client";
/**
 * The StudyFlow connection: its web-app address. (StudyFlow takes the app's everyday writes without a key.)
 */

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SettingsRow } from "./controls.tsx";
import { okJson } from "@/lib/ok-json";

export function StudyflowSection() {
	// StudyFlow's web-app address: not secret, so it is shown and can be edited.
	const [addr, setAddr] = useState<string | null>(null);
	const [addrDraft, setAddrDraft] = useState("");
	const [addrBusy, setAddrBusy] = useState(false);
	const [addrNote, setAddrNote] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		void fetch("/api/studyflow/address").then(okJson).then((j: { execUrl?: string }) => { if (live) { setAddr(j.execUrl ?? ""); setAddrDraft(j.execUrl ?? ""); } }).catch(() => undefined); // a blank field can still be filled and saved; saving reports its own failure
		return () => { live = false; };
	}, []);
	const saveAddr = async () => {
		if (!addrDraft.trim() || addrBusy) return;
		setAddrBusy(true);
		setAddrNote(null);
		try {
			const r = await fetch("/api/studyflow/address", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ execUrl: addrDraft }) });
			const j = (await r.json()) as { execUrl?: string; error?: string };
			if (!r.ok) throw new Error(j.error ?? "Could not save the address.");
			setAddr(j.execUrl ?? ""); setAddrDraft(j.execUrl ?? "");
			setAddrNote("Saved.");
		} catch (e) {
			setAddrNote(e instanceof Error ? e.message : "Could not save the address.");
		} finally {
			setAddrBusy(false);
		}
	};
	return (
		<div data-testid="studyflow-section" className="flex flex-col gap-2">
			<SettingsRow label="StudyFlow address" hint="The web-app address of your StudyFlow (Apps Script, Deploy, Web app). It ends in /exec.">
				<span className="flex w-80 max-w-[55%] shrink-0 items-center gap-2">
					<input
						type="url"
						autoComplete="off"
						aria-label="StudyFlow address"
						data-testid="studyflow-address"
						placeholder="https://script.google.com/macros/s/…/exec"
						value={addrDraft}
						onChange={(e) => setAddrDraft(e.target.value)}
						onKeyDown={(e) => { if (e.key === "Enter") void saveAddr(); }}
						className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground"
					/>
					<Button size="xs" disabled={addrBusy || !addrDraft.trim() || addrDraft.trim() === addr} title={addrBusy ? "Saving" : !addrDraft.trim() ? "Type an address first" : addrDraft.trim() === addr ? "This is already the saved address" : undefined} onClick={() => void saveAddr()}>Save</Button>
				</span>
			</SettingsRow>
			{addrNote && <p className="text-xs text-muted-foreground" role="status">{addrNote}</p>}
		</div>
	);
}
