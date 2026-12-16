import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { keyWhen, labelIsValid, revokeTitle } from "../components/dashboard/bot-keys";

const root = path.join(import.meta.dirname, "..");

test("key timestamps read 'Created just now' and 'Revoked just now'", () => {
  const recent = new Date(Date.now() - 5_000).toISOString();
  assert.equal(`Created ${keyWhen(recent)}`, "Created just now");
  assert.equal(`Revoked ${keyWhen(recent)}`, "Revoked just now");
  const minutes = new Date(Date.now() - 5 * 60_000).toISOString();
  assert.equal(keyWhen(minutes), "5m ago");
});

test("the revoke sheet names the key", () => {
  assert.equal(revokeTitle({ label: "Archive reader" }), 'Revoke "Archive reader"?');
  assert.equal(revokeTitle({ label: null }), 'Revoke "Unnamed Key"?');
});

test("a key label is optional and valid up to 40 characters", () => {
  assert.equal(labelIsValid(""), true);
  assert.equal(labelIsValid("Archive reader"), true);
  assert.equal(labelIsValid("x".repeat(40)), true);
  assert.equal(labelIsValid("x".repeat(41)), false);
});

test("the key-card rise and revoke collapse are off under reduced motion", () => {
  const css = readFileSync(path.join(root, "app/globals.css"), "utf8");
  assert.match(css, /\.key-rise \{ animation: key-rise 200ms ease-out both; \}/);
  assert.match(css, /\.key-row\.is-collapsing \{\s*animation: key-collapse 220ms ease-out both;/);
  const blocks = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}\n/g)].map((m) => m[1]);
  assert.ok(
    blocks.some((block) => /\.key-rise, \.key-row\.is-collapsing \{ animation: none !important; \}/.test(block)),
    "reduced-motion block turns off the key rise and collapse",
  );
});

test("tier segments and tier selects use the UI font with normal tracking", () => {
  const css = readFileSync(path.join(root, "app/globals.css"), "utf8");
  assert.match(css, /\.key-tier-segmented \.segment \{[^}]*font-family: var\(--font-ui\);[^}]*letter-spacing: normal;/);
  assert.match(css, /\.tier-select select \{\s*font-family: var\(--font-ui\);\s*letter-spacing: normal;/);
});

test("tier labels draw the proportional hyphen, the label input is left-aligned, and the sheet's Revoke is destructive red", () => {
  const css = readFileSync(path.join(root, "app/globals.css"), "utf8");
  assert.match(css, /\.key-tier-segmented \.segment,\n\.tier-select select,[\s\S]*?font-variant-numeric: normal;\n\s*letter-spacing: 0;/);
  assert.match(css, /\.key-label-input \{[^}]*text-align: left;/);
  assert.match(css, /\.sheet \.btn-destructive \{\s*background: #d13e40;\s*color: #fff;\s*font-weight: 600;/);
  assert.match(css, /\[data-theme="dark"\] \.sheet \.btn-destructive \{ background: #e84447; color: #fff; \}/);
  assert.match(css, /\[data-theme="system"\] \.sheet \.btn-destructive \{ background: #e84447; color: #fff; \}/);
});

test("tier labels and revoke links use a plain hyphen and a real ellipsis", () => {
  const src = readFileSync(path.join(root, "components/dashboard/bot-keys.tsx"), "utf8");
  assert.ok(src.includes('read_only: "Read-Only"'));
  assert.ok(src.includes("Revoke\u2026"));
  assert.ok(!/[\u2010\u2011]/.test(src));
});
