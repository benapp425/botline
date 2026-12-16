import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import sharp from "sharp";
import manifest from "../app/manifest";
import { applyHostedOrigin } from "../lib/server/http";
import { PINNED_PUBLIC_ORIGIN, PRODUCT_NAME } from "../lib/site";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

function withEnv(values: Record<string, string | undefined>, fn: () => void) {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function walk(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path, ext));
    else if (ext.test(name)) out.push(path);
  }
  return out;
}

test("PINNED_PUBLIC_ORIGIN is the single source of the published origin", () => {
  assert.equal(PINNED_PUBLIC_ORIGIN, "https://botline.apps.grok.bot");

  // The Grok Build fallback for BOTLINE_PUBLIC_ORIGIN is the constant.
  withEnv({ BOTLINE_PUBLIC_ORIGIN: undefined, CURSOR_APP_ID: "app_example" }, () => {
    applyHostedOrigin();
    assert.equal(process.env.BOTLINE_PUBLIC_ORIGIN, PINNED_PUBLIC_ORIGIN);
  });
  // A set value still wins, and off the host nothing is pinned.
  withEnv({ BOTLINE_PUBLIC_ORIGIN: "https://botline.example.com", CURSOR_APP_ID: "app_example" }, () => {
    applyHostedOrigin();
    assert.equal(process.env.BOTLINE_PUBLIC_ORIGIN, "https://botline.example.com");
  });
  withEnv({ BOTLINE_PUBLIC_ORIGIN: undefined, CURSOR_APP_ID: undefined }, () => {
    applyHostedOrigin();
    assert.equal(process.env.BOTLINE_PUBLIC_ORIGIN, undefined);
  });

  // metadataBase is built from the constant (app/layout.tsx loads next/font, so read its source).
  assert.match(read("app/layout.tsx"), /metadataBase: new URL\(PINNED_PUBLIC_ORIGIN\)/);

  // No other code writes the origin out.
  const host = new URL(PINNED_PUBLIC_ORIGIN).host;
  const code = [
    ...["app", "components", "lib", "ui"].flatMap((dir) => walk(join(ROOT, dir), /\.(tsx?|mjs|jsx?)$/)),
    join(ROOT, "middleware.ts"),
    join(ROOT, "instrumentation.ts"),
    join(ROOT, "next.config.ts"),
  ];
  const hits = code.filter((file) => readFileSync(file, "utf8").includes(host)).map((file) => relative(ROOT, file));
  assert.deepEqual(hits, ["lib/site.ts"]);
});

test("lib/site.ts has no imports, so middleware and client code can load it", () => {
  assert.doesNotMatch(read("lib/site.ts"), /^\s*import\s/m);
});

test("the SVG favicon is the plain b and swaps to the dark green on dark tabs", () => {
  const svg = read("app/icon.svg");
  assert.match(svg, /#1F6F5C/);
  assert.match(svg, /@media \(prefers-color-scheme: dark\)\s*\{[^}]*#5FBFA4/);
  assert.doesNotMatch(svg, /<circle/, "the ringed mark is only for 32 px and up");
  assert.doesNotMatch(svg, /#1B1B1A/i, "the old line icon is gone");
  // The .ico is the light fallback.
  const ico = readFileSync(join(ROOT, "app/favicon.ico"));
  assert.equal(ico.readUInt16LE(2), 1, "favicon.ico is an icon resource");
  assert.equal(ico.readUInt16LE(4), 3, "favicon.ico has 16, 32 and 48 px frames");
});

test("the apple-touch-icon is 180x180 and the manifest names Backchannel with 192 and 512 icons", async () => {
  const apple = await sharp(join(ROOT, "app/apple-icon.png")).metadata();
  assert.deepEqual([apple.width, apple.height], [180, 180]);

  const m = manifest();
  assert.equal(m.name, PRODUCT_NAME);
  assert.equal(m.name, "Backchannel");
  assert.equal(m.short_name, "Backchannel");
  const icons = m.icons ?? [];
  for (const size of [192, 512]) assert.ok(icons.some((icon) => icon.sizes === `${size}x${size}` && icon.purpose === "any"), `${size} icon`);
  assert.ok(icons.some((icon) => icon.purpose === "maskable"), "maskable icon");
  for (const icon of icons) {
    const file = join(ROOT, "public", icon.src);
    assert.ok(existsSync(file), icon.src);
    const meta = await sharp(file).metadata();
    assert.equal(`${meta.width}x${meta.height}`, icon.sizes, icon.src);
  }
});

test("brand SVGs carry no middle-dot or bullet separators and every light file has a dark pair", () => {
  const svgs = [
    ...walk(join(ROOT, "public/brand"), /\.svg$/),
    ...walk(join(ROOT, "docs/assets"), /\.svg$/),
    join(ROOT, "app/icon.svg"),
  ];
  assert.ok(svgs.length >= 9);
  for (const file of svgs) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /[·•]|&(middot|bull);|&#(183|8226|x0*b7|x2022);/i, relative(ROOT, file));
    assert.doesNotMatch(text, /Botline/, relative(ROOT, file));
  }
  for (const file of walk(join(ROOT, "public/brand"), /-light\.svg$/)) {
    assert.ok(existsSync(file.replace(/-light\.svg$/, "-dark.svg")), `${relative(ROOT, file)} has a dark pair`);
  }
});

test("the lockup and rail use the new mark, and switch light and dark with the theme", () => {
  const wordmark = read("components/wordmark.tsx");
  assert.match(wordmark, /\/brand\/\$\{name\}-light\.svg/);
  assert.match(wordmark, /\/brand\/\$\{name\}-dark\.svg/);
  assert.match(wordmark, /md: \{ mark: 32, gap: 9, scale: 0\.35 \}/);
  // Header lockups keep scale 0.30 or more. The sidebar lockup is smaller by design (about 15 px cap height);
  // every size must keep the 8.5-unit underline at 1.5 px or more, and a ringed mark at 20 px or more.
  assert.match(wordmark, /sm: \{ mark: 20, gap: 6, scale: 0\.2161 \}/);
  const sizes = [...wordmark.matchAll(/(\w+): \{ mark: (\d+), gap: \d+, scale: ([\d.]+) \}/g)];
  assert.deepEqual(sizes.map((match) => match[1]), ["sm", "md", "lg"]);
  for (const [, size, mark, scale] of sizes) {
    if (size !== "sm") assert.ok(Number(scale) >= 0.3, `wordmark scale ${scale}`);
    assert.ok(8.5 * Number(scale) >= 1.5, `${size} underline ${8.5 * Number(scale)} px`);
    assert.ok(Number(mark) >= 20, `${size} mark ${mark} px`);
  }
  const css = read("app/globals.css");
  assert.match(css, /\[data-theme="dark"\] img\.brand-dark \{ display: block; \}/);
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{\s*\[data-theme="system"\] img\.brand-light \{ display: none; \}/);
  assert.match(read("components/dashboard/shell.tsx"), /<BrandMark \/>/);
  assert.ok(!existsSync(join(ROOT, "public/favicon.ico")), "one favicon.ico, from app/");
});
