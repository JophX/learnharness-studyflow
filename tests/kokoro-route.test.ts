import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseEngine, splitForKokoro } from "../lib/kokoro-route";

// The real model is never loaded here: only the pure routing is tested.

test("chunker: one piece per sentence, first piece is a single short sentence", () => {
	const out = splitForKokoro("Force equals mass times acceleration. A heavier body needs more force. It therefore speeds up much less.");
	assert.deepEqual(out, ["Force equals mass times acceleration.", "A heavier body needs more force.", "It therefore speeds up much less."]);
});

test("chunker: a long sentence breaks at a comma and every piece stays within the limit", () => {
	const long = `${"This clause keeps going, ".repeat(30)}and then it ends.`;
	const out = splitForKokoro(long, 100);
	assert.ok(out.length > 1);
	for (const p of out) assert.ok(p.length <= 100, p);
	assert.equal(out.join(" ").replace(/\s+/g, " "), long.replace(/\s+/g, " "));
});

test("chunker: tiny scraps join their neighbour; empty text gives nothing", () => {
	assert.deepEqual(splitForKokoro("Yes. The derivative of x squared is two x."), ["Yes. The derivative of x squared is two x."]);
	assert.deepEqual(splitForKokoro("  \n "), []);
});

test("routing: English goes to Kokoro, Swedish and unknown-region variants stay on the existing engine", () => {
	assert.equal(chooseEngine("en", "unknown"), "kokoro");
	assert.equal(chooseEngine("en-GB", "ready"), "kokoro");
	assert.equal(chooseEngine("sv", "unknown"), "existing");
	assert.equal(chooseEngine("sv-SE", "ready"), "existing");
});

test("fallback: once Kokoro has failed, English uses the existing engine", () => {
	assert.equal(chooseEngine("en", "failed"), "existing");
	assert.equal(chooseEngine("en-US", "failed"), "existing");
});

test("voice list: Kokoro's voices for English (default first), nothing for Swedish or after a failure", async () => {
	const { kokoroVoiceOptions, validKokoroVoice } = await import("../lib/kokoro-route");
	const en = kokoroVoiceOptions("en-US", "unknown");
	assert.ok(en && en.length >= 3 && en.length <= 4);
	assert.equal(en[0]!.value, "af_heart");
	assert.equal(kokoroVoiceOptions("sv", "ready"), null);
	assert.equal(kokoroVoiceOptions("en", "failed"), null);
	assert.equal(validKokoroVoice("am_michael"), "am_michael");
	assert.equal(validKokoroVoice("bogus"), "af_heart");
});

test("first piece: a long opening sentence is cut at its first clause so sound starts sooner", () => {
	const out = splitForKokoro("When a plant absorbs light, chlorophyll passes the energy on to a chain of reactions that build sugar from carbon dioxide and water.");
	assert.equal(out[0], "When a plant absorbs light,");
	assert.equal(out.join(" "), "When a plant absorbs light, chlorophyll passes the energy on to a chain of reactions that build sugar from carbon dioxide and water.");
});

test("first piece: no clause break means a cut at 8 words; a short first sentence is left alone; later pieces are normal", () => {
	const out = splitForKokoro("Plants capture light with chlorophyll and the energy drives a chain of reactions that fixes carbon dioxide into glucose. It also releases oxygen.");
	assert.equal(out[0], "Plants capture light with chlorophyll and the energy");
	assert.equal(out[0]!.split(" ").length, 8);
	assert.equal(out.join(" "), "Plants capture light with chlorophyll and the energy drives a chain of reactions that fixes carbon dioxide into glucose. It also releases oxygen.");
	assert.equal(splitForKokoro("Photosynthesis is how plants turn light into sugar. It happens in leaves.")[0], "Photosynthesis is how plants turn light into sugar.");
});
