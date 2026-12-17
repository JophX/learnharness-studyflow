import { Home } from "@/components/home";
import { ensureDefaultModels } from "@/src/server";
import { resolveSettings, slotsConfigured } from "@/src/core";

// The knowledge graph (propositions and reasoning chains carried across sessions), restored 12 Nov: reached from the Concepts map.
// Dynamic: the configured state is server-rendered, and every navigation re-reads the record.
export const dynamic = "force-dynamic";

export default function GraphPage() {
	const record = ensureDefaultModels();
	const rendering = resolveSettings(record ?? null).graph.rendering;
	return <Home initialConfigured={slotsConfigured(record?.models)} rendering={rendering} />;
}
