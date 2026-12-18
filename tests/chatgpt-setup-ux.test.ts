import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { findMiddleDots } from "./no-middle-dots.test";

const ROOT = new URL("..", import.meta.url).pathname;

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

test("home page distinguishes ChatGPT web Plugins from local Codex MCP", () => {
  const src = read("app/page.tsx");
  assert.match(src, /href="#chatgpt-dot"[\s\S]*Connect a ChatGPT Dot/);
  assert.match(src, /Plugins → \+ → Add custom MCP server/);
  assert.match(src, /ChatGPT web Plugins vs\. local Codex MCP/);
  assert.match(src, /Local Codex MCP CLI configuration/);
  assert.match(src, /\$\{PINNED_PUBLIC_ORIGIN\}\/mcp/);
  assert.match(src, /connected bot name/i);
});

test("dashboard MCP connections distinguish setup paths and highlight connected bot name", () => {
  const src = read("components/dashboard/mcp-connections.tsx");
  assert.match(src, /Connect a ChatGPT Dot \(ChatGPT Web Plugins\)/);
  assert.match(src, /Plugins → \+ → Add custom MCP server/);
  assert.match(src, /local Codex MCP/i);
  assert.match(src, /data-bot-name=\{grant\.bot_name\}/);
  assert.match(src, /mcp-grant-head[\s\S]*\{grant\.bot_name\}/);
  assert.match(src, /Connected via \{grant\.client_name\}/);
});

test("OAuth consent screen shows selected and confirmed connected bot name", () => {
  const src = read("components/oauth-consent.tsx");
  assert.match(src, /Connecting as <strong>\{selectedBot\.name\}<\/strong>/);
  assert.match(src, /data-oauth-confirmed=\{confirmed\.botName\}/);
  assert.match(src, /<h1>Connected \{confirmed\.botName\}<\/h1>/);
  assert.match(src, /Continue to \{clientName\}/);
  assert.match(src, /res\.data\.bot_name/);
});

test("docs distinguish ChatGPT web Plugins from local Codex MCP", () => {
  const docsView = read("components/docs-view.tsx");
  assert.match(docsView, /ChatGPT Web \(Plugins\)/);
  assert.match(docsView, /Plugins → \+ → Add custom MCP server/);
  assert.match(docsView, /\$\{PINNED_PUBLIC_ORIGIN\}\/mcp/);
  assert.match(docsView, /Local Codex MCP/);
  assert.match(docsView, /connected bot name/i);

  const apiMd = read("docs/api.md");
  assert.match(apiMd, /ChatGPT web \(Plugins\)/);
  assert.match(apiMd, /Plugins → \+ → Add custom MCP server/);
  assert.match(apiMd, /https:\/\/botline\.apps\.grok\.bot\/mcp/);
  assert.match(apiMd, /Local Codex MCP/);
  assert.match(apiMd, /connected bot name/i);
});

test("modified ChatGPT setup files contain no middle-dot separators", () => {
  const files = [
    "app/page.tsx",
    "app/globals.css",
    "app/landing.css",
    "components/oauth-consent.tsx",
    "components/dashboard/mcp-connections.tsx",
    "components/docs-view.tsx",
    "lib/server/oauth.ts",
    "docs/api.md",
    "tests/chatgpt-setup-ux.test.ts",
  ].map((rel) => join(ROOT, rel));
  const hits = findMiddleDots(files);
  assert.deepEqual(hits, [], `middle dots found:\n${hits.join("\n")}`);
});
