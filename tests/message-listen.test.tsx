import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageListen, listenText } from "../components/message-listen.tsx";
import { stripForSpeech } from "../lib/speech-text.ts";

describe("MessageListen", () => {
	test("renders on assistant messages only", () => {
		assert.ok(renderToStaticMarkup(<MessageListen role="assistant" text="Hello." />).includes("read-aloud-toggle"));
		assert.equal(renderToStaticMarkup(<MessageListen role="user" text="Hello." />), "");
		assert.equal(renderToStaticMarkup(<MessageListen text="  " />), "");
	});
	test("is hidden until hover or focus", () => {
		const html = renderToStaticMarkup(<MessageListen text="Hi" />);
		assert.ok(html.includes("opacity-0") && html.includes("group-hover:opacity-100") && html.includes("focus-within:opacity-100"));
	});
	test("the text read is the message text, stripped for speech", () => {
		const text = listenText([{ type: "reasoning", text: "hidden" }, { type: "text", text: "We get **$x^2$**." }, { type: "tool-quiz" }, { type: "text", text: "Done." }]);
		assert.equal(text, "We get **$x^2$**.\nDone.");
		assert.equal(stripForSpeech(text), "We get x squared.\nDone.");
	});
});
