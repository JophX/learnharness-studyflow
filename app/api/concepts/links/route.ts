import { addLink, removeLink } from "@/src/server";
import type { ConceptLinkType } from "@/src/core";

export const dynamic = "force-dynamic";

const TYPES: ConceptLinkType[] = ["prerequisite", "same-as", "contrast", "application", "part-of", "related"];

/** The learner links two concepts: { a, b, type, how }. For prerequisite, a comes first. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { a?: unknown; b?: unknown; type?: unknown; how?: unknown };
	if (typeof body.a !== "string" || typeof body.b !== "string" || !body.a.trim() || !body.b.trim()) return Response.json({ error: "Name both concepts." }, { status: 400 });
	const type = TYPES.includes(body.type as ConceptLinkType) ? (body.type as ConceptLinkType) : "related";
	addLink(body.a, body.b, typeof body.how === "string" && body.how.trim() ? body.how.trim() : "Linked by you.", type, "you");
	return Response.json({ ok: true });
}

/** Hide a link, written or found in the text: { a, b, type }. */
export async function DELETE(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { a?: unknown; b?: unknown; type?: unknown };
	if (typeof body.a !== "string" || typeof body.b !== "string") return Response.json({ error: "Name both concepts." }, { status: 400 });
	removeLink(body.a, body.b, TYPES.includes(body.type as ConceptLinkType) ? (body.type as ConceptLinkType) : undefined);
	return Response.json({ ok: true });
}
