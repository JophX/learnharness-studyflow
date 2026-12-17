import "./helpers/private-data.ts";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { MAX_IMAGE_BYTES, ImageError, isImageName, readChatImage, saveChatImage, sniffImage } from "../src/server/chat-images.ts";
import { chatImageRef, imageFilesFromClipboard, isChatImage, splitImages, uploadChatImages } from "../components/chat-images.ts";

const win = (p: string) => p.replaceAll("/", String.fromCharCode(92));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 1]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

describe("server: accept and skip", () => {
	it("recognises png, jpg, gif and webp by their bytes, nothing else", () => {
		assert.deepEqual([PNG, JPG, GIF, WEBP].map(sniffImage), ["png", "jpg", "gif", "webp"]);
		assert.equal(sniffImage(new TextEncoder().encode("%PDF-1.7 hello")), null);
		assert.equal(sniffImage(new Uint8Array()), null);
	});
	it("names", () => {
		assert.ok(["a.PNG", "b.jpeg", "c.webp", "d.gif", "e.jpg"].every(isImageName));
		assert.ok(!["a.pdf", "b.svg", "c.png.exe", "png"].some(isImageName));
	});
	it("stores an image under the chat dir and never overwrites", () => {
		const a = saveChatImage({ chatId: "chat1", name: "shot.png", bytes: PNG });
		const b = saveChatImage({ chatId: "chat1", name: "shot.png", bytes: PNG });
		assert.notEqual(a.path, b.path);
		assert.match(b.name, /^shot-2\.png$/);
		assert.deepEqual(new Uint8Array(fs.readFileSync(a.path)), PNG);
		assert.match(a.path.replaceAll("\\", "/"), /\/chat-images\/chat1\/shot\.png$/);
	});
	it("the extension comes from the bytes, not the sent name; paths in names are flattened", () => {
		const r = saveChatImage({ chatId: "chat2", name: win("../../evil.exe.png"), bytes: JPG });
		assert.match(r.name, /^evil\.exe\.jpg$/);
		assert.match(r.path.replaceAll("\\", "/"), /\/chat-images\/chat2\/evil\.exe\.jpg$/);
	});
	it("refuses a non-image, an oversized image and a bad chat id with a plain message", () => {
		assert.throws(() => saveChatImage({ chatId: "c", name: "x.png", bytes: new TextEncoder().encode("not an image") }), (e: unknown) => e instanceof ImageError && e.status === 415);
		const big = new Uint8Array(MAX_IMAGE_BYTES + 1); big.set(PNG);
		assert.throws(() => saveChatImage({ chatId: "c", name: "x.png", bytes: big }), (e: unknown) => e instanceof ImageError && e.status === 413 && /10 MB/.test(e.message));
		assert.throws(() => saveChatImage({ chatId: "../x", name: "x.png", bytes: PNG }), ImageError);
	});
	it("serves a stored image back by chat and name only", () => {
		const r = saveChatImage({ chatId: "chat3", name: "p.png", bytes: PNG });
		assert.equal(readChatImage("chat3", r.name)?.mime, "image/png");
		assert.equal(readChatImage("chat3", "../chat2/evil.exe.jpg"), null);
		assert.equal(readChatImage("chat3", "missing.png"), null);
	});
});

const file = (name: string, type: string, size = 4) => new File([new Uint8Array(size)], name, { type });
const item = (f: File | null, type = f?.type ?? "", kind = "file") => ({ kind, type, getAsFile: () => f });

describe("client: clipboard parsing", () => {
	it("a screenshot is only an item (bitmap): taken and named", () => {
		const out = imageFilesFromClipboard({ files: [], items: [item(file("image.png", "image/png"))] }, () => 7);
		assert.deepEqual(out.map((f) => f.name), ["pasted-7-1.png"]);
	});
	it("one image listed in both files and items is attached once", () => {
		const f = file("image.png", "image/png");
		assert.equal(imageFilesFromClipboard({ files: [f], items: [item(f)] }).length, 1);
	});
	it("Explorer-copied files: all images kept with their names, non-images ignored", () => {
		const out = imageFilesFromClipboard({ files: [file("a.png", "image/png"), file("b.jpg", "image/jpeg"), file("notes.pdf", "application/pdf")], items: [] });
		assert.deepEqual(out.map((f) => f.name), ["a.png", "b.jpg"]);
	});
	it("several pasted bitmaps all come through, uniquely named", () => {
		const out = imageFilesFromClipboard({ files: [], items: [item(file("image.png", "image/png")), item(file("image.png", "image/png"))] }, () => 1);
		assert.deepEqual(out.map((f) => f.name), ["pasted-1-1.png", "pasted-1-2.png"]);
	});
	it("text-only, string items and empty clipboards give nothing", () => {
		assert.deepEqual(imageFilesFromClipboard({ files: [], items: [item(null, "text/plain", "string"), item(null, "text/html", "string")] }), []);
		assert.deepEqual(imageFilesFromClipboard(null), []);
		assert.deepEqual(imageFilesFromClipboard({}), []);
	});
	it("image items whose getAsFile is null are skipped; svg is not a chat image", () => {
		assert.deepEqual(imageFilesFromClipboard({ items: [item(null, "image/png")] }), []);
		assert.ok(!isChatImage({ name: "a.svg", type: "image/svg+xml" }));
		assert.ok(isChatImage({ name: "a.WEBP", type: "" }));
	});
	it("splits picked files into images and the rest", () => {
		const s = splitImages([{ file: file("a.png", "image/png"), rel: "a.png" }, { file: file("b.pdf", "application/pdf"), rel: "b.pdf" }]);
		assert.deepEqual([s.images.length, s.rest.length], [1, 1]);
	});
	it("refuses over 10 MB before sending, with a plain message", async () => {
		let called = 0;
		const out = await uploadChatImages("c1", [file("big.png", "image/png", 10 * 1024 * 1024 + 1)], (async () => { called++; return Response.json({}); }) as typeof fetch);
		assert.equal(called, 0);
		assert.match(out.problems[0]!, /over 10 MB/);
	});
	it("uploads and returns the stored path; a server refusal comes back as a message", async () => {
		const api = (async (u: string | URL | Request) => String(u).includes("bad") ? Response.json({ error: "nope" }, { status: 415 }) : Response.json({ path: win("C:/d/chat-images/c1/a.png") })) as typeof fetch;
		const out = await uploadChatImages("c1", [file("a.png", "image/png"), file("bad.png", "image/png")], api);
		assert.deepEqual(out, { paths: [win("C:/d/chat-images/c1/a.png")], problems: ["nope"] });
	});
	it("a stored path maps back to its thumbnail ref", () => {
		assert.deepEqual(chatImageRef(win("C:/d/chat-images/c1/a b.png")), { chatId: "c1", name: "a b.png" });
		assert.equal(chatImageRef(win("C:/d/other/a.png")), null);
	});
});
