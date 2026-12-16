import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { MessageView } from "../lib/contract";
import { pageCsp } from "../lib/csp";
import { base64Bytes, previewOf, shareCount, threadFilesFrom, utf8Base64 } from "../ui/data/thread-files";
import { PROJECTS, THREADS } from "../ui/mock/data";

const bytes = (...values: number[]) => new Uint8Array(values);
const ascii = (text: string) => new Uint8Array(Array.from(text, (char) => char.charCodeAt(0)));

test("previews are picked from the bytes, never the path", () => {
  assert.deepEqual(previewOf(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0), null), { kind: "image", mime: "image/png" });
  assert.deepEqual(previewOf(bytes(0xff, 0xd8, 0xff, 0xe0), null), { kind: "image", mime: "image/jpeg" });
  assert.deepEqual(previewOf(ascii("GIF89a...."), null), { kind: "image", mime: "image/gif" });
  assert.deepEqual(previewOf(ascii("GIF87a...."), null), { kind: "image", mime: "image/gif" });
  assert.deepEqual(previewOf(ascii("RIFF\0\0\0\0WEBPVP8 "), null), { kind: "image", mime: "image/webp" });
  assert.deepEqual(previewOf(ascii("RIFF\0\0\0\0WAVEfmt "), null), { kind: "binary" }, "a RIFF that isn't WebP is not an image");
  assert.deepEqual(previewOf(ascii("%PDF-1.7\n"), "%PDF-1.7\n"), { kind: "pdf" }, "a PDF wins over its text decoding");
  assert.deepEqual(previewOf(ascii("const a = 1;\n"), "const a = 1;\n"), { kind: "text" });
  assert.deepEqual(previewOf(ascii("<svg xmlns='http://www.w3.org/2000/svg'/>"), "<svg xmlns='http://www.w3.org/2000/svg'/>"), { kind: "text" }, "SVG shows as code, never rendered");
  assert.deepEqual(previewOf(bytes(0, 1, 2, 0xfe), null), { kind: "binary" });
  assert.deepEqual(previewOf(bytes(), ""), { kind: "text" }, "an empty file is empty text");
  assert.deepEqual(previewOf(bytes(0x89, 0x50), null), { kind: "binary" }, "a cut-off signature is not an image");
});

test("base64 round-trips UTF-8 text", () => {
  const text = "Tide at dusk. Café, 21:00.";
  assert.equal(new TextDecoder().decode(base64Bytes(utf8Base64(text))), text);
});

test("share counts read as Title Case words", () => {
  assert.equal(shareCount(1), "1 Share");
  assert.equal(shareCount(3), "3 Shares");
});

test("demo files: replies included, grouped by file, newest share first", () => {
  const lumen = THREADS.find((thread) => thread.id === "thr_lumen");
  assert.ok(lumen);
  const listed = threadFilesFrom(lumen.id, "bot_harbor", lumen.messages, PROJECTS);
  assert.deepEqual(
    listed.files.map((file) => [file.path, file.shares.map((share) => [share.message_id, share.parent_id])]),
    [
      ["notes/tide.txt", [["msg_l3r1", "msg_l3"]]],
      ["notes/harbor.md", [["msg_l3", null]]],
    ],
  );
  const pin = lumen.messages.find((message) => message.id === "msg_l3");
  assert.ok(pin);
  // A second, newer share of harbor.md moves it to the top and counts both.
  const again: MessageView = { ...pin, id: "msg_l9", parent_id: null, created_at: "2026-12-15T21:40:00.000Z" };
  const twice = threadFilesFrom(lumen.id, "bot_harbor", [...lumen.messages, again], PROJECTS);
  assert.equal(twice.files[0]?.path, "notes/harbor.md");
  assert.equal(twice.files[0]?.share_count, 2);
  assert.deepEqual(twice.files[0]?.shares.map((share) => share.message_id), ["msg_l9", "msg_l3"]);
  // A file the seed doesn't know is listed, unavailable, under the path the message carried.
  const lost: MessageView = { ...pin, id: "msg_l10", created_at: "2026-12-15T21:41:00.000Z", attachment: { ...pin.attachment!, file_id: "file_gone", path: "old/gone.md" } };
  const gone = threadFilesFrom(lumen.id, "bot_harbor", [lost], PROJECTS).files[0];
  assert.equal(gone?.available, false);
  assert.equal(gone?.path, "old/gone.md");
  assert.equal(gone?.head_version_id, null);
});

test("the page may frame only blob: URLs (the PDF preview) and still can't be framed", () => {
  const policy = pageCsp("n", false);
  assert.match(policy, /(^|; )frame-src blob:(;|$)/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /object-src 'none'/);
});

test("files stylesheet: motion is opacity only when reduced, and paths draw the plain hyphen", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const files = css.slice(css.indexOf("Thread Files: the side pane"));
  assert.match(files, /\.side-view\[data-swap="true"\] \{ animation: side-swap var\(--motion\) var\(--ease\); \}/);
  assert.match(files, /\.tf-view\[data-dir="forward"\] \{ animation: tf-forward/);
  assert.match(files, /\.msg\[data-jumped="true"\]::after \{[^}]*animation: jump-glow 1600ms/);
  const reduced = files.slice(files.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.side-view\[data-swap\], \.tf-view\[data-dir\] \{ animation: fade-only 100ms linear !important; \}/);
  assert.match(files, /\.tf \.row-name, \.tf-path[^{]*\{ font-variant-numeric: normal; \}/);
  // Files is wider than Info at 1280, and the column eases between them.
  assert.match(css, /\.shell\[data-side="files"\] \{ --side-pane-w: 360px; \}/);
  assert.match(css, /\.info-inner \{ width: var\(--side-pane-w\);/);
});

test("files panel copy: Title Case headings and buttons, no middle dots, no emoji", () => {
  const source = readFileSync(new URL("../components/dashboard/thread-files.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /[·•]/);
  assert.doesNotMatch(source, /\p{Extended_Pictographic}/u);
  for (const label of ["No Files Yet", "File Unavailable", "Show in Thread", "Couldn’t Load Files", "Can’t Preview This File", "Download PDF", "History"]) {
    assert.ok(source.includes(label), label);
  }
});
