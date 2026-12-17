"use client";

import { useAutoReadSetting } from "@/components/auto-read-setting";
import { setAutoRead } from "@/lib/auto-read";
import { setKokoroEnabled } from "@/lib/kokoro-client";
import { SettingsRow, Toggle } from "./controls.tsx";

/** "Read aloud automatically": the same switch as the read-aloud options popover, kept where settings are looked for. */
export function ReadAloudSetting() {
	const on = useAutoReadSetting();
	return (
		<SettingsRow label="Read aloud automatically" hint="Each new reply and question is read to you as it arrives" testid="setting-auto-read">
			<Toggle checked={on} onChange={setAutoRead} label="Read aloud automatically" />
		</SettingsRow>
	);
}

/** "Natural voice (Kokoro)": off by default; saved with the app settings so the server also knows. */
export function NaturalVoiceSetting({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
	return (
		<SettingsRow label="Natural voice (Kokoro)" hint="A more natural voice. Uses about 2.6 GB of memory while it's loaded." testid="setting-natural-voice">
			<Toggle
				checked={checked}
				onChange={(on) => {
					setKokoroEnabled(on);
					onChange(on);
				}}
				label="Natural voice (Kokoro)"
			/>
		</SettingsRow>
	);
}
