import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

/**
 * Design rule: no middle-dot separators (U+00B7, U+2022) anywhere in rendered UI.
 * Scans the UI sources for the characters themselves and for the ways code can spell them.
 */
const ROOT = new URL("..", import.meta.url).pathname;
const DIRS = ["app", "components", "ui", "lib"];
const EXT = /\.(tsx?|css|jsx?|mjs|json|mdx?)$/;

/** Only non-rendered code may be allow-listed, with a reason. Empty today. */
const ALLOW: { file: string; reason: string }[] = [];

/**
 * Allow-listed rendered text: the masked-secret bullets (U+2022 repeated, e.g. "ok_••••7f3a",
 * "whsec_••••abcd"). They hide characters; they do not separate items. Runs of two or more
 * bullets are removed before scanning; a lone bullet is still reported.
 */
const MASK = /\u2022{2,}/g;

const PATTERNS: [string, RegExp][] = [
  ["U+00B7", /\u00b7/],
  ["U+2022", /\u2022/],
  ["U+2027", /\u2027/],
  ["U+2219", /\u2219/],
  ["U+30FB", /\u30fb/],
  ["escape", /\\u\{?0*(00b7|2022)\}?/i],
  ["hex escape", /\\x(b7)\b/i],
  ["html entity", /&(middot|bull);/i],
  ["numeric entity", /&#(183|8226|x0*b7|x2022);/i],
  ["css escape", /\\(0000b7|00b7|b7|002022|2022)\s/i],
];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (EXT.test(name)) out.push(path);
  }
  return out;
}

export function findMiddleDots(files: string[]): string[] {
  const hits: string[] = [];
  for (const file of files) {
    const rel = relative(ROOT, file);
    if (ALLOW.some((a) => a.file === rel)) continue;
    readFileSync(file, "utf8").split("\n").forEach((raw, i) => {
      const line = raw.replace(MASK, "");
      for (const [name, re] of PATTERNS) if (re.test(line)) hits.push(`${rel}:${i + 1} (${name}) ${line.trim()}`);
    });
  }
  return hits;
}

test("no middle-dot separators in app, components, ui, or lib sources", () => {
  const files = DIRS.flatMap((d) => walk(join(ROOT, d)));
  assert.ok(files.length > 50, `scanned ${files.length} files`);
  const hits = findMiddleDots(files);
  assert.deepEqual(hits, [], `middle dots found:\n${hits.join("\n")}`);
});

test("the scanner catches each spelling of a middle dot", () => {
  const samples = ["a \u00b7 b", "\u2022", "\"\\u00b7\"", "\"\\u2022\"", "&middot;", "&bull;", "&#183;", "&#xB7;", "&#8226;", 'content: "\\00b7 "'];
  for (const sample of samples) {
    assert.ok(PATTERNS.some(([, re]) => re.test(sample)), `missed ${JSON.stringify(sample)}`);
  }
  assert.ok(!PATTERNS.some(([, re]) => re.test("****7f3a ordinary text")), "false positive");
  assert.ok(!PATTERNS.some(([, re]) => re.test("ok_\u2022\u2022\u2022\u20227f3a".replace(MASK, ""))), "mask should be allowed");
  assert.ok(PATTERNS.some(([, re]) => re.test("a \u2022 b".replace(MASK, ""))), "a lone bullet is still a separator");
});
