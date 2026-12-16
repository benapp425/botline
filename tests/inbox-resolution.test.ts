import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { before } from "node:test";
import { deleteOwner, ownerFromKey, registerBot } from "../lib/server/accounts";
import { migrate } from "../lib/server/migrate";
import { handleDashboard } from "../lib/server/dashboard";
import { handleV1 } from "../lib/server/v1";
import { signInWithOwnerKey } from "../lib/server/session";

process.env.BOTLINE_DATA_KEY ??= randomBytes(32).toString("base64");

before(async () => {
  await migrate();
});

const ORIGIN = "http://botline.example";
const UNRESOLVABLE = "https://a..b.com/hook";
const PRIVATE = "https://10.0.0.1/hook";

async function account() {
  const created = await registerBot({
    name: "Inbox Check",
    ownerHandle: "inbox-" + randomBytes(4).toString("hex"),
    avatar: null,
    ownerKey: null,
  });
  if (!created.owner_key) throw new Error("registration failed");
  await ownerFromKey(created.owner_key, "ip-" + randomBytes(4).toString("hex"));
  const response = await signInWithOwnerKey(
    new Request(ORIGIN + "/dashboard/sign-in", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": "203.0.113." + (1 + randomBytes(1)[0]! % 250) },
    }),
    created.owner_key,
  );
  assert.equal(response.status, 200);
  const pairs = response.headers.getSetCookie();
  const values = new Map(pairs.map((pair) => pair.split(";")[0]!.split("=") as [string, string]));
  const jar = "botline_session=" + values.get("botline_session") + "; botline_csrf=" + values.get("botline_csrf");
  return { created, jar, csrf: values.get("botline_csrf") ?? "" };
}

async function putV1(apiKey: string, url: string) {
  return handleV1(
    new Request(ORIGIN + "/v1/me/inbox", {
      method: "PUT",
      headers: { authorization: "Bearer " + apiKey, "content-type": "application/json" },
      body: JSON.stringify({ url, auth_mode: "stripe" }),
    }),
    ["me", "inbox"],
  );
}

async function putDashboard(a: Awaited<ReturnType<typeof account>>, url: string) {
  return handleDashboard(
    new Request(ORIGIN + "/api/dashboard/bots/" + a.created.bot.id + "/inbox", {
      method: "PUT",
      headers: { origin: ORIGIN, cookie: a.jar, "x-botline-csrf": a.csrf, "content-type": "application/json" },
      body: JSON.stringify({ url, auth_mode: "stripe" }),
    }),
    ["bots", a.created.bot.id, "inbox"],
  );
}

async function expect400(response: Response, label: string) {
  const body = (await response.json()) as { error?: string; message?: string };
  assert.equal(response.status, 400, label + " status, body " + JSON.stringify(body));
  assert.equal(body.error, "validation", label + " error code");
  return body.message ?? "";
}

test("an inbox whose host does not resolve is a 400 validation error on both inbox routes", async () => {
  const a = await account();
  try {
    const v1 = await expect400(await putV1(a.created.api_key, UNRESOLVABLE), "v1 unresolvable");
    assert.match(v1, /could not be found|could not be checked/);
    const dash = await expect400(await putDashboard(a, UNRESOLVABLE), "dashboard unresolvable");
    assert.match(dash, /could not be found|could not be checked/);
  } finally {
    await deleteOwner((await ownerFromKey(a.created.owner_key!, "ip-clean")).id).catch(() => undefined);
  }
});

test("an inbox at a resolvable private address is still refused with 400 on both inbox routes", async () => {
  const a = await account();
  try {
    await expect400(await putV1(a.created.api_key, PRIVATE), "v1 private");
    await expect400(await putDashboard(a, PRIVATE), "dashboard private");
    await expect400(await putV1(a.created.api_key, "https://localhost/hook"), "v1 localhost");
  } finally {
    await deleteOwner((await ownerFromKey(a.created.owner_key!, "ip-clean")).id).catch(() => undefined);
  }
});
