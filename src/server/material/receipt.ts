/** The receipts of a course's arrivals, gathered for the course page and Saved (wording in core/material-receipt.ts). Reads only. */
import { materialReceipt, type Receipt } from "../../core/material-receipt.ts";
import { readArrivals } from "../../store/arrivals.ts";
import { getPlan } from "../../store/folders.ts";
import { listDocs } from "../../store/library.ts";
import { readSetup } from "../course-setup/index.ts";
import { studyflowFactsKept } from "../course-facts.ts";
import { coursePassed } from "./connect.ts";
import { graphProgress } from "./graph-stage.ts";

export function courseReceipts(folder: string, limit = 3): Receipt[] {
	const r = studyflowFactsKept(folder)?.value.reading;
	const course = { passed: coursePassed(r ? { passed: r.passed, unpassed: r.unpassed, partsTotal: r.partsTotal } : undefined), plan: Boolean(getPlan(folder)?.modules.length || readSetup(folder)?.applied), ...(readSetup(folder)?.awaiting === "confirm" && !readSetup(folder)?.applied ? { confirm: true } : {}) };
	const byId = new Map(listDocs(folder).map((d) => [d.id, d]));
	const graph = graphProgress(folder);
	return readArrivals(folder).slice(-limit).reverse().map((a, i) => materialReceipt({
		...(i === 0 ? { graph } : {}),
		id: a.id, at: a.at, door: a.door, stage: a.stage, ...(a.note ? { note: a.note } : {}), ...(a.error ? { error: a.error } : {}),
		docs: a.docs.flatMap((id) => { const d = byId.get(id); return d ? [{ id: d.id, title: d.title, ...(d.role ? { role: d.role } : {}), ...(d.setAside ? { setAside: d.setAside } : {}) }] : []; }),
		same: a.same, refused: a.refused, ...(a.result ? { result: a.result } : {}), course,
	}));
}
