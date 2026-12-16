import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { messageLine, type MessageView, type PublicBot, type ThreadFile, type ThreadFileShare } from "../lib/contract";
import { pageCsp } from "../lib/csp";
import { KIND_PREFIX_BYTES, kindOf } from "../lib/file-kind";
import { base64Bytes, previewOf, rowDetail, shareCount, threadFilesFrom, utf8Base64 } from "../ui/data/thread-files";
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

test("the list's kind comes from the first bytes, by the preview's rules", () => {
  const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0);
  assert.equal(kindOf(png, true), "image");
  assert.equal(kindOf(bytes(0xff, 0xd8, 0xff, 0xe0), true), "image");
  assert.equal(kindOf(ascii("RIFF\0\0\0\0WEBPVP8 "), true), "image");
  assert.equal(kindOf(ascii("%PDF-1.7\n"), true), "pdf");
  assert.equal(kindOf(ascii("const a = 1;\n"), true), "text");
  assert.equal(kindOf(ascii("<svg/>"), true), "text", "SVG is text, never an image");
  assert.equal(kindOf(bytes(), true), "text", "an empty file is empty text");
  assert.equal(kindOf(bytes(0x61, 0, 0x62), true), "binary", "a NUL byte is not text, as on the server");
  assert.equal(kindOf(bytes(0x63, 0x61, 0x66, 0xe9), true), "binary", "Latin-1 is not UTF-8");
  assert.equal(kindOf(ascii("RIFF\0\0\0\0WAVEfmt "), true), "binary");
  // A prefix may end inside a multi-byte character; only a complete file is held to its last byte.
  const euro = new TextEncoder().encode("ab€");
  assert.equal(kindOf(euro.slice(0, 3), false), "text");
  assert.equal(kindOf(euro.slice(0, 3), true), "binary");
  assert.equal(KIND_PREFIX_BYTES, 4096);
});

test("a share's line is its message's first line of text, at most 80 characters", () => {
  assert.equal(messageLine("Soundings attached."), "Soundings attached.");
  assert.equal(messageLine("\n\n   Soundings attached.  \r\nMore below."), "Soundings attached.");
  assert.equal(messageLine("   \n\t\n"), "", "no text line, no line");
  const long = "Tide ".repeat(30).trim();
  const cut = messageLine(long);
  assert.equal(Array.from(cut).length, 80);
  assert.ok(cut.endsWith("…"));
  assert.equal(messageLine("é".repeat(80)), "é".repeat(80), "80 characters fit whole");
  assert.equal(Array.from(messageLine("😀".repeat(90))).length, 80, "characters, not UTF-16 units");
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
  // Each share names who wrote its version, not who shared it: Lumen shared Harbor's tide v3, Harbor shared Lumen's harbor.md v7.
  assert.deepEqual(
    listed.files.map((file) => [file.shares[0]?.shared_by.id, file.shares[0]?.version_author?.id]),
    [
      ["bot_lumen", "bot_harbor"],
      ["bot_harbor", "bot_lumen"],
    ],
  );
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
  assert.equal(gone?.kind, null);
  assert.equal(gone?.shares[0]?.version_author, null);
  // Demo shares carry their message's first line and the file its kind, like the server's.
  assert.deepEqual(
    listed.files.map((file) => [file.kind, file.shares.map((share) => share.message_line)]),
    [
      ["text", ["The tide hours are in notes/tide.txt."]],
      ["text", ["Pinned notes/harbor.md at v7."]],
    ],
  );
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

test("files list rows: a 36 px tile by type beside the two text lines, every row at least 67 px", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const files = css.slice(css.indexOf("Thread Files: the side pane"));
  // Every row is at least 67 px, so image rows match the rest at every width.
  assert.match(files, /\.tf-rows \.row \{ grid-template-columns: 36px minmax\(0, 1fr\); min-height: 67px; align-content: center; \}/);
  // Trails keep their lines' heights, so Untrusted or a count can't grow a row past the others or shift its lines.
  assert.match(files, /\.tf-rows \.row-trail \{ line-height: 19px; \}/);
  assert.match(files, /\.tf-rows \.tf-when \{ line-height: 20px; \}/);
  assert.match(files, /\.tf-tile \{[^}]*width: 36px; height: 36px;/);
  assert.match(files, /\.tf-thumb img \{[^}]*object-fit: cover;[^}]*border-radius: inherit;/);
  // The two lines (20 + 1 + 19 = 40) are taller than the tile.
  assert.match(css, /\.row-name \{[^}]*line-height: 20px;/);
  assert.match(css, /\.row-preview \{[^}]*line-height: 19px;/);
  assert.match(css, /\.row-main \{ min-width: 0; display: grid; gap: 1px; \}/);
  assert.doesNotMatch(files, /\.tf-compare|\.tf-actions/, "the range beside the tabs and the Show in Thread pill are gone");
});

test("history rows: the full author name on line 1; the note truncates on line 2 and the chips never shrink or wrap", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const files = css.slice(css.indexOf("Thread Files: the side pane"));
  assert.match(files, /\.tf-version-author \{ min-width: 0; overflow-wrap: anywhere; \}/);
  assert.doesNotMatch(files, /\.tf-version-author \{[^}]*ellipsis/);
  assert.match(files, /\.tf-version-note \{[^}]*text-overflow: ellipsis; white-space: nowrap;/);
  assert.match(files, /\.tf-tags \{ display: inline-flex; flex: none; gap: 6px; \}/);
  // The share label sits as far above its first row's text as History's label sits above its current row.
  assert.match(files, /\.tf-section > \.tf-label \{ margin-bottom: 6px; \}/);
  assert.match(files, /\.tf-history \.list-label, \.tf-label \{ padding: 4px 10px 8px; \}/);
  assert.match(files, /\.tf-tags \.version-tag \{ white-space: nowrap; \}/);
  const source = readFileSync(new URL("../components/dashboard/thread-files.tsx", import.meta.url), "utf8");
  const row = source.slice(source.indexOf('className="version-row"'), source.indexOf("</ol>"));
  assert.ok(row.indexOf("tf-version-author") < row.indexOf("version-time"), "time follows the name on line 1");
  assert.ok(row.indexOf("tf-version-sub") < row.indexOf(">Current<"), "the chips are on line 2");
  assert.ok(row.indexOf("tf-version-note") < row.indexOf("tf-tags"), "the note comes before the chips");
});

test("side pane motion, Files and Info alike: opaque pane, content slides 24 px and fades, 240 ms ease-out in, 180 ms ease-in out", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const files = css.slice(css.indexOf("Thread Files: the side pane"));
  assert.match(files, /:root \{ --side-in: 240ms; --side-out: 180ms; --ease-in: cubic-bezier\(0\.4, 0, 1, 1\); \}/);
  assert.match(css, /--ease: cubic-bezier\(0\.2, 0\.7, 0\.2, 1\);/, "opening keeps the ease-out");
  // The content moves; the rules don't name a side, so Info and Files share them.
  assert.match(files, /\n\.info-inner \{ transform: translateX\(24px\); opacity: 0; transition: transform var\(--side-out\) var\(--ease-in\), opacity var\(--side-out\) var\(--ease-in\); \}/);
  assert.match(files, /\n\.shell\[data-info="open"\] \.info-inner \{ transform: none; opacity: 1; transition-duration: var\(--side-in\); transition-timing-function: var\(--ease\); \}/);
  assert.doesNotMatch(css, /data-side="files"\][^{]*\{[^}]*(animation|transition)/, "no motion rule is Files only");
  assert.doesNotMatch(files, /@keyframes files-(in|out|fade-out)/, "the pane itself never fades");
  // 1280: content pinned to the column's right edge; the column closes over 180 ms ease-in too.
  assert.match(files, /\.info \{ display: flex; justify-content: flex-end; align-items: flex-start; \}/);
  assert.match(files, /\.shell\[data-closing="true"\] \{ transition-duration: var\(--side-out\); transition-timing-function: var\(--ease-in\); \}/);
  // 390: the pane covers the thread at once, held opaque while its content fades out; the thread stays put.
  assert.match(files, /\.shell\[data-pane\] \.pane\.info \{ transition: none; \}/);
  assert.match(files, /\.shell\[data-pane="info"\] \.detail \{ transform: none; filter: none; \}/);
  assert.match(files, /\.shell\[data-closing="true"\]:not\(\[data-pane="info"\]\) \.pane\.info \{ animation: side-hold var\(--side-out\) linear; \}/);
  assert.match(files, /@keyframes side-hold \{ from, to \{ visibility: visible; transform: none; \} \}/);
  const reduced = files.slice(files.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.info-inner \{ transform: none !important; transition: opacity var\(--side-out\) var\(--ease-in\) !important; \}/);
  assert.match(reduced, /\.shell\[data-info="open"\] \.info-inner \{ transition: opacity var\(--side-in\) var\(--ease\) !important; \}/);
  assert.match(reduced, /\.shell\[data-pane\] \.pane\.info \{ opacity: 1 !important; transition: none !important; \}/);
  assert.match(reduced, /\.shell\[data-closing="true"\]\[data-route="thread"\] \{ --side-w: 64px; --info-w: var\(--side-pane-w\); \}/);
  // The shell marks the close long enough for the 180 ms close to finish.
  const shell = readFileSync(new URL("../components/dashboard/shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /export const SIDE_CLOSE_MS = 200;/);
  assert.match(shell, /data-closing=\{closing \? "true" : undefined\}/);
});

test("headings focused in code show no ring in any pane; real controls keep theirs", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const rule = /\n:is\(h1, h2, h3, h4, h5, h6, \[data-pane-title\], \.pane\)\[tabindex="-1"\]:is\(:focus, :focus-visible\) \{ outline: none; \}/;
  assert.match(css, rule);
  // One app-wide rule, not one for the side pane only.
  assert.doesNotMatch(css, /\.pane\.info \[data-pane-title\]:focus/);
  // It names headings only: no control loses its ring.
  const selector = css.match(rule)?.[0] ?? "";
  assert.doesNotMatch(selector, /\b(button|a|input|select|textarea|summary)\b|\.row|\.btn/);
  assert.match(css, /\n:focus-visible \{\n  outline: 2px solid var\(--signal\);/);
  assert.match(css, /\.tf-code:focus-visible \{ outline: 2px solid var\(--signal\);/);
  // Every heading the code focuses carries tabindex -1, so the rule covers it: PaneHead titles and the thread name
  // get it from focusPane at runtime; a file's path and the error and owner key titles have it in markup.
  const shell = readFileSync(new URL("../components/dashboard/shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /querySelectorAll<HTMLElement>\("\[data-pane-title\]"\)/);
  assert.match(shell, /target\.setAttribute\("tabindex", "-1"\)/);
  // With no heading drawn yet, focusPane focuses the pane itself; the detail pane is tabindex -1 in markup.
  assert.match(shell, /\.find\(\s*\(el\) => !el\.closest\("\.pane-ghost"\) && (!el\.closest\("\[aria-busy='true'\]"\) && )?isShown\(el\),?\s*\) \?\? pane;/);
  assert.match(shell, /<main className="pane detail" id="content" tabIndex=\{-1\}/);
  const kit = readFileSync(new URL("../components/kit.tsx", import.meta.url), "utf8");
  assert.match(kit, /<h1 className="pane-head-title" data-pane-title="">/);
  assert.match(kit, /<h2 className="pane-head-title" data-pane-title="">/);
  const threads = readFileSync(new URL("../components/dashboard/threads.tsx", import.meta.url), "utf8");
  assert.match(threads, /<h2 className="thread-name" ref=\{titleRef\} data-pane-title="">/);
  const files = readFileSync(new URL("../components/dashboard/thread-files.tsx", import.meta.url), "utf8");
  assert.match(files, /<h2 className="tf-path mono" [^>]*tabIndex=\{-1\}>/);
  assert.match(readFileSync(new URL("../components/app-error.tsx", import.meta.url), "utf8"), /<h1 ref=\{heading\} tabIndex=\{-1\}>/);
  assert.match(readFileSync(new URL("../components/owner-key-reveal.tsx", import.meta.url), "utf8"), /<h2 id="owner-key-title" ref=\{titleRef\} tabIndex=\{-1\}>/);
});

test("Info and Files share one Done: the same classes, never underlined, the keyboard ring kept", () => {
  const kit = readFileSync(new URL("../components/kit.tsx", import.meta.url), "utf8");
  assert.match(kit, /export function DoneButton\(\{ onClick \}: \{ onClick: \(\) => void \}\) \{\n  return \(\n    <button type="button" className="text-btn text-btn-strong done-btn" onClick=\{onClick\}>\n      Done\n    <\/button>/);
  const info = readFileSync(new URL("../components/dashboard/bot-info.tsx", import.meta.url), "utf8");
  const files = readFileSync(new URL("../components/dashboard/thread-files.tsx", import.meta.url), "utf8");
  assert.match(info, /trailing=\{onDone \? <DoneButton onClick=\{onDone\} \/> : null\}/);
  assert.match(files, /const done = <DoneButton onClick=\{onClose\} \/>;/);
  for (const source of [info, files]) assert.doesNotMatch(source, />\s*Done\s*</, "no hand-made Done button");
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const plain = css.indexOf(".text-btn:hover { text-decoration: underline;");
  const done = css.indexOf(".done-btn, .done-btn:hover, .done-btn:focus-visible { text-decoration: none; }");
  assert.ok(plain > 0 && done > plain, "Done's rule follows the text button's hover underline, so it wins at the same specificity");
  assert.doesNotMatch(css, /\.done-btn[^{]*\{[^}]*outline: none/, "Done keeps its keyboard ring");
});

test("list rows name the newest shared version's author; Untrusted holds line 2 and the count moves up", () => {
  const source = readFileSync(new URL("../components/dashboard/thread-files.tsx", import.meta.url), "utf8");
  const row = source.slice(source.indexOf("{list.map((item) => {"), source.indexOf("</ul>"));
  assert.match(row, /const \{ version: shown, author, unavailable, spoken \} = rowDetail\(item\);/);
  assert.match(row, /const untrusted = author !== null && author\.id !== viewer\.as;/);
  assert.match(row, /\{author \? <span className="tf-by">\{author\.name\}<\/span> : null\}/);
  assert.doesNotMatch(row, /shared_by/, "the row never names the last sharer");
  const [line1, line2] = row.split('<span className="row-preview tf-meta">');
  assert.ok(line1 && line2);
  assert.match(line1, /\{countUp \? <span className="tf-count">\{count\}<\/span> : null\}/, "the count joins the time on line 1");
  assert.match(line2, /\{untrusted \? <span className="untrusted">Untrusted<\/span> : null\}/);
  assert.match(line2, /\{count && !countUp \? <span className="tf-count">\{count\}<\/span> : null\}/);
  assert.match(row, /const countUp = untrusted && count !== null;/);
});

test("files panel copy: Title Case headings and buttons, no middle dots, no emoji", () => {
  const source = readFileSync(new URL("../components/dashboard/thread-files.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /[·•]/);
  assert.doesNotMatch(source, /\p{Extended_Pictographic}/u);
  for (const label of ["No Files Yet", "File Unavailable", "Show Message", "Couldn’t Load Files", "Can’t Preview This File", "Download PDF", "History", "Shared in This Thread"]) {
    assert.ok(source.includes(label), label);
  }
  assert.ok(!source.includes("Show in Thread"), "the Show in Thread button and its labels are gone");
  // The detail bar holds only Back and Done; the path below it is the heading.
  assert.match(source, /<PaneHead center heading=\{false\} back=\{\{ label: "Files", onClick: onBack, wide: true \}\} title=\{null\} trailing=\{done\} \/>/);
  assert.match(source, /<h2 className="tf-path mono" id=\{pathId\} data-pane-title="" tabIndex=\{-1\}>/);
  assert.match(source, /className="tf-detail" role="region" aria-labelledby=\{pathId\}/);
  // The panel's diff reads "v1 to v2"; the project diff page keeps its arrow.
  assert.match(source, /<DiffView [^>]*joiner="to" \/>/);
  const diff = readFileSync(new URL("../components/diff-view.tsx", import.meta.url), "utf8");
  assert.match(diff, /joiner = "→"/);
  assert.match(diff, /\{fromLabel\} \{joiner\} \{toLabel\}/);
});

const bot = (id: string, name: string): PublicBot => ({ id, name }) as PublicBot;
const shareOf = (over: Partial<ThreadFileShare>): ThreadFileShare => ({
  message_id: "msg_1",
  parent_id: null,
  version_id: "ver_1",
  version_number: 1,
  version_label: "v1",
  shared_by: bot("bot_south", "South"),
  version_author: bot("bot_south", "South"),
  shared_at: "2026-12-16T10:00:00.000Z",
  message_line: "",
  ...over,
});
const fileOf = (over: Partial<ThreadFile>, shares: ThreadFileShare[]): ThreadFile => ({
  project_id: "prj_1",
  project_name: "Harbor Log",
  file_id: "fil_1",
  path: "notes/tide.txt",
  available: true,
  head_version_id: "ver_1",
  head_version_number: 1,
  head_version_label: "v1",
  size: 12,
  share_count: shares.length,
  last_shared_at: "2026-12-16T10:00:00.000Z",
  kind: "text",
  shares,
  ...over,
});
const gone = { available: false, project_name: null, head_version_id: null, head_version_number: null, head_version_label: null, size: null, kind: null } as const;

test("an unavailable file's line 2 reads its newest shared version, then Unavailable; just Unavailable once the version is gone", () => {
  // Available: the version and who wrote it.
  assert.deepEqual(rowDetail(fileOf({}, [shareOf({})])), { version: "v1", author: bot("bot_south", "South"), unavailable: false, spoken: "v1 by South" });
  // The bot left the project: the server keeps the version label and drops the author.
  const left = fileOf(gone, [shareOf({ version_number: 3, version_label: "v3", version_author: null }), shareOf({ message_id: "msg_0" })]);
  assert.deepEqual(rowDetail(left), { version: "v3", author: null, unavailable: true, spoken: "v3 unavailable" });
  // A label missing but the number known still shows the real label.
  assert.equal(rowDetail(fileOf(gone, [shareOf({ version_number: 2, version_label: null, version_author: null })])).version, "v2");
  // An author never shows on an unavailable row, even if one were sent.
  assert.equal(rowDetail(fileOf(gone, [shareOf({})])).author, null);
  // The version was removed: no label, the word alone.
  assert.deepEqual(rowDetail(fileOf(gone, [shareOf({ version_number: null, version_label: null, version_author: null })])), {
    version: null,
    author: null,
    unavailable: true,
    spoken: "unavailable",
  });
});

test("unavailable rows: Unavailable sits on line 2 after the version, once, in ink-2; the trail never repeats it", () => {
  const source = readFileSync(new URL("../components/dashboard/thread-files.tsx", import.meta.url), "utf8");
  const row = source.slice(source.indexOf("{list.map((item) => {"), source.indexOf("</ul>"));
  const [, line2] = row.split('<span className="row-preview tf-meta">');
  assert.ok(line2);
  const [meta, trail] = line2.split('<span className="row-trail">');
  assert.ok(meta && trail);
  assert.match(meta, /\{shown \? <span className="mono tf-version">\{shown\}<\/span> : null\}[\s\S]*\{unavailable \? <span className="tf-gone">Unavailable<\/span> : null\}/);
  assert.doesNotMatch(trail, /Unavailable|tf-gone/, "the right column does not say it again");
  assert.equal(row.match(/Unavailable/g)?.length, 1);
  assert.doesNotMatch(row, /"unavailable"/, "the label says it once, through rowDetail");
  assert.match(row, /\n\s+spoken,\n/);
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.tf-meta \.tf-gone \{ flex: none; color: var\(--ink-2\); white-space: nowrap; \}/);
  assert.match(css, /\.tf-version \{ font-size: 12\.5px; color: var\(--ink-2\); \}/);
});
