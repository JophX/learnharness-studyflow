"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { useSettingsDialog } from "@/components/settings/settings-dialog";

/** What /settings does: open the settings dialog (on ?section= when given) and leave the URL at the app's home page, so closing the dialog leaves the student on a real page and never in a new chat. */
export function settingsRoute(section: string | null): { section?: string; to: string } {
	return { ...(section ? { section } : {}), to: "/today" };
}

export function SettingsRoute() {
	const { open } = useSettingsDialog();
	const router = useRouter();
	const section = useSearchParams().get("section");
	useEffect(() => {
		const r = settingsRoute(section);
		open(r.section);
		router.replace(r.to);
	}, [open, router, section]);
	return null;
}
