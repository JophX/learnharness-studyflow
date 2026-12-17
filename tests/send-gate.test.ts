import test from "node:test";
import assert from "node:assert/strict";
import { composerSendAllowed } from "../components/send-gate";

const base = { pending: false, pageMode: false, activeProblem: false, compacting: false };
test("a pending question never blocks a free message, in page mode or in the dock (C14)", () => {
	assert.equal(composerSendAllowed({ ...base, pending: true, pageMode: true }), true);
	assert.equal(composerSendAllowed({ ...base, pending: true }), true);
});
test("compaction and active problems still block", () => {
	assert.equal(composerSendAllowed({ ...base, pageMode: true, compacting: true }), false);
	assert.equal(composerSendAllowed({ ...base, pageMode: true, activeProblem: true }), false);
	assert.equal(composerSendAllowed(base), true);
});
