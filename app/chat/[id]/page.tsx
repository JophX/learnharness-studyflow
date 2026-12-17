import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { tabTitleOf } from "@/src/core/tab-title";
import { slotsConfigured } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, lessonPageFor, ensureDefaultModels, pendingTurnError } from "@/src/server";

export const dynamic = "force-dynamic";

/** The tab names the session as the sidebar does. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return { title: tabTitleOf(getChat(id)?.title) };
}

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const chat = getChat(id);
	if (!chat) notFound();
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = ensureDefaultModels();
	const lessonPage = await lessonPageFor(chat);
	return (
		<Chat
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			opening={chat.opening === true}
			kind={chat.kind ?? "teach"}
			idleAtOpenMs={Math.max(0, Date.now() - Date.parse(chat.updatedAt ?? "") || 0)}
			// Wave D: the record IS native agent history — the client view is
				// derived app-side (core/view.ts projectView; GET serves the same
				// native messages).
				initialMessages={chat.messages}
			initialError={pendingTurnError(chat.id, chat.messages)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={isTurnRunning(chat.id)}
			initiallyCompacting={compactionInFlight(chat.id)}
			lessonPage={lessonPage}
			courseCheck={chat.purpose === "course-probe" && chat.folder ? chat.folder : undefined}
		/>
	);
}
