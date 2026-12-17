/** The end-of-session report on the Finish card: the message's lines (S05 wording) and, quietly, why nothing was synced. */

export interface SessionReportData {
	message?: string;
	notSynced?: string;
}

/** The fixes a notSynced reason names; each opens the course's setup for the folder. */
const FIXES = ["set it up from its folder", "link it from its folder"];

export function SessionReport({ report, folder }: { report: SessionReportData; folder?: string }) {
	const lines = (report.message ?? "").split("\n").filter(Boolean);
	const reason = report.notSynced;
	const fix = reason ? FIXES.find((f) => reason.includes(f)) : undefined;
	const at = reason && fix ? reason.indexOf(fix) : -1;
	return (
		<div className="mt-2 space-y-0.5 text-xs" data-testid="study-finish-report">
			{lines.map((line, i) => <p key={i} className={i === 0 ? "font-medium" : "text-muted-foreground"}>{line}</p>)}
			{reason && (
				<p className="pt-1 text-muted-foreground/80" data-testid="study-finish-notsynced">
					{fix && folder && at >= 0 ? <>{reason.slice(0, at)}<a href={`/course/new?folder=${encodeURIComponent(folder)}`} className="underline">{fix}</a>{reason.slice(at + fix.length)}</> : reason}
				</p>
			)}
		</div>
	);
}
