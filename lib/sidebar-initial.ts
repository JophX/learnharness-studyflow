import { compactionInFlight, isTurnRunning, listChats, listFolders } from "@/src/server";
import { recapLines } from "@/src/server/summaries";
import type { ChatListItem, FolderSummary } from "@/src/core";

/** The session list with live flags: what /api/chats answers, also rendered into the first HTML so the sidebar never waits for hydration + a request. */
export function chatListItems(): ChatListItem[] {
	const recaps = recapLines();
	return listChats().map((c) => ({
		...c,
		busy: isTurnRunning(c.id),
		compacting: compactionInFlight(c.id),
		...(recaps[c.id] ? { recap: recaps[c.id] } : {}),
	}));
}

/** The sidebar's first data, or nothing if the store cannot be read (the client then fetches as before). */
export function sidebarInitial(): { chats: ChatListItem[]; folders: FolderSummary[] } | undefined {
	try {
		return { chats: chatListItems(), folders: listFolders() };
	} catch (error) {
		// Never swallow silently: an undefined here renders a skeleton sidebar on the server and a different tree on the client (hydration mismatch).
		console.error("[sidebarInitial] could not read the session list; the sidebar will fetch it on the client:", error);
		return undefined;
	}
}
