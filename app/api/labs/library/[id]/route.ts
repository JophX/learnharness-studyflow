import { getLabHtml } from "@/src/store/lab-library";

/** The stored lab page (docs/LESSON_ARCHITECTURE.md 5.4): the chat holds only { labId, version }; the frame fetches the page here. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const html = getLabHtml(id);
	if (html === null) return Response.json({ error: "no such lab" }, { status: 404 });
	return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, max-age=60", "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:" } });
}
