import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { REPLIES_MOTION, repliesLabel } from "../lib/replies-ui";

test("collapsed replies label has no middle dot and uses lowercase 'just now'", () => {
  assert.deepEqual(repliesLabel(3, "Just now"), { count: "3 Replies", last: "Last reply just now" });
  assert.deepEqual(repliesLabel(1, "2h ago"), { count: "1 Reply", last: "Last reply 2h ago" });
  assert.deepEqual(repliesLabel(2, null), { count: "2 Replies", last: null });
});

test("replies motion is about 220 ms with a 40 ms stagger", () => {
  assert.equal(REPLIES_MOTION.stagger, 40);
  assert.equal(REPLIES_MOTION.duration + REPLIES_MOTION.stagger * 2, REPLIES_MOTION.total);
});

test("replies stylesheet: one unfilled toggle, one rail per reply, no motion when reduced", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const toggle = css.match(/\.replies-toggle \{[^}]*\}/)?.[0] ?? "";
  assert.match(toggle, /background: none/);
  assert.doesNotMatch(css, /\.replies-toggle:hover \{[^}]*background/);
  // The reply's own segment sits on the rail (list padding 12 px), not beside it.
  assert.match(css, /\.msg-reply\[data-untrusted="true"\]::before \{[^}]*left: -12px;[^}]*width: 2px;/);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.replies-panel, \.replies-list::before, \.replies-list > \.msg-reply[^{]*\{ transition: none !important; \}/);
});
