import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SessionReport } from "../components/session-report.tsx";

describe("the session report on the Finish card", () => {
	const message = "Finished 5 h 10 min of planned lesson time in 7 h studied (74%)\nLikely cause: 4 misses on row operations.\nNext: the next lesson starts there.";
	it("shows the message line by line", () => {
		const html = renderToStaticMarkup(<SessionReport report={{ message }} folder="matris" />);
		assert.match(html, /Finished 5 h 10 min of planned lesson time in 7 h studied \(74%\)/);
		assert.match(html, /Likely cause: 4 misses on row operations\./);
		assert.match(html, /Next: the next lesson starts there\./);
		assert.doesNotMatch(html, /notsynced/);
	});
	it("says why nothing was synced, quietly, with the fix as a link to the course setup", () => {
		const html = renderToStaticMarkup(<SessionReport report={{ message, notSynced: "not synced: this course has no plan in StudyFlow yet; set it up from its folder." }} folder="matris" />);
		assert.match(html, /not synced: this course has no plan in StudyFlow yet; <a href="\/course\/new\?folder=matris"[^>]*>set it up from its folder<\/a>\./);
	});
	it("a reason with no fix stays plain text", () => {
		const html = renderToStaticMarkup(<SessionReport report={{ message, notSynced: "not synced: StudyFlow is not connected." }} folder="matris" />);
		assert.match(html, /not synced: StudyFlow is not connected\./);
		assert.doesNotMatch(html, /<a /);
	});
	it("the too-early note is shown as it is", () => {
		assert.match(renderToStaticMarkup(<SessionReport report={{ message: "Too early to say: under 20 min studied." }} />), /Too early to say: under 20 min studied\./);
	});
});
