import { Suspense } from "react";
import { SettingsRoute } from "@/components/settings/settings-route";

export const metadata = { title: "Settings · Learning Harness" };

/**
 * Settings is a centered dialog over the app (settings-app wave). This route
 * opens that dialog and moves to Today, so a typed or bookmarked /settings
 * shows Settings instead of landing in a new chat.
 */
export default function SettingsPage() {
	return <Suspense fallback={null}><SettingsRoute /></Suspense>;
}
