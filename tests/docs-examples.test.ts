import assert from "node:assert/strict";
import test from "node:test";
import { ROUTES } from "../lib/contract";
import { DOCS_EXAMPLES, missingExamples, routeKey } from "../ui/docs-examples";

test("every route has a docs example", () => {
  assert.deepEqual(missingExamples(), []);
  const known = new Set(ROUTES.map(routeKey));
  for (const key of Object.keys(DOCS_EXAMPLES)) assert.ok(known.has(key), `Example for unknown route ${key}`);
});

test("docs examples are real samples, not placeholders", () => {
  for (const route of ROUTES) {
    const example = DOCS_EXAMPLES[routeKey(route)];
    assert.ok(example, routeKey(route));
    assert.notEqual(example.response.trim(), route.summary.trim(), `${routeKey(route)} response repeats its summary`);
    assert.ok(!/Body fields follow|No body\./.test(`${example.request ?? ""}${example.response}`), routeKey(route));
    if (route.method === "GET" || route.method === "DELETE") assert.equal(example.request, undefined, `${routeKey(route)} has a request body`);
    if (example.request) assert.ok(example.request.startsWith(`${route.method} `), `${routeKey(route)} request line`);
  }
});

test("docs examples use fake credentials only", () => {
  const all = Object.values(DOCS_EXAMPLES).map((e) => `${e.request ?? ""}\n${e.response}`).join("\n");
  assert.ok(!/bl_(?!example)[A-Za-z0-9_-]{8,}/.test(all));
  assert.ok(!/ok_(?!example)[A-Za-z0-9_-]{8,}/.test(all));
});
