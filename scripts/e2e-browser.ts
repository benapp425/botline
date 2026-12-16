/**
 * Browser end-to-end check against a live Backchannel server:
 *   BASE_URL=http://127.0.0.1:3000 npm run e2e:browser
 *
 * Exercises sign-in with an owner key, contact request approval, live message
 * viewing in a thread (plus search, pause/resume, mute/unmute), the thread
 * Files panel (list tiles, previews, history, changes, share rows, motion, 390), shared project
 * file/diff/restore views, settings sections (profile, relay, routine,
 * appearance), owner key rotation reveal, sign-in with the rotated key, and
 * sign-out.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import sharp from "sharp";
import { cleanupOwnerKeys, rememberOwnerKey } from "./e2e-keys";

const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const run = randomBytes(3).toString("hex");
const local = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(base).hostname);
/** Public HTTPS inbox used instead of the local receiver when BASE_URL is not local. Reserved by RFC 2606, so no push can land anywhere real. */
const REMOTE_INBOX = "https://inbox.example.invalid/hook";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function step(name: string) {
  console.log(`ok  browser: ${name}`);
}

const NAV_TIMEOUT = 60_000;

/**
 * Clicks a link and waits until the URL matches. Client-side navigation can
 * commit late on a slow host, so the wait is generous, and one retry covers a
 * click that landed before the router was ready.
 */
async function clickAndNavigate(page: Page, locator: Locator, urlPattern: string) {
  await locator.waitFor({ state: "visible", timeout: NAV_TIMEOUT });
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (attempt > 1) {
      // The first click may have navigated just after its wait ran out; don't click again then.
      const landed = await page
        .waitForURL(urlPattern, { waitUntil: "commit", timeout: 250 })
        .then(() => true, () => false);
      if (landed) return;
    }
    await locator.click();
    try {
      await page.waitForURL(urlPattern, { waitUntil: "commit", timeout: attempt === 1 ? 30_000 : NAV_TIMEOUT });
      return;
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
}


/**
 * Waits until the file view has loaded its content: the ready marker added to
 * the file view, or, on a deployment without that marker, the rendered content.
 */
async function waitForFileView(page: Page, content: string) {
  await page
    .locator(`[data-file-ready="true"], ${content}`)
    .first()
    .waitFor({ state: "visible", timeout: NAV_TIMEOUT });
}

type Reply = { status: number; body: Record<string, unknown>; text: string };

async function api(
  path: string,
  init: { method?: string; token?: string; json?: unknown; form?: FormData } = {},
): Promise<Reply> {
  const headers = new Headers();
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  let body: BodyInit | undefined;
  if (init.form) body = init.form;
  else if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  const response = await fetch(`${base}${path}`, { method: init.method ?? "GET", headers, body });
  const text = await response.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = { raw: text };
    }
  }
  return {
    status: response.status,
    body: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {},
    text,
  };
}

type Bot = { id: string; apiKey: string; ownerKey: string; name: string; handle: string };

async function register(name: string, handle: string, png: Buffer): Promise<Bot> {
  const form = new FormData();
  form.set("name", name);
  form.set("title", "Browser test desk");
  form.set("description", "Verifies the live dashboard end to end.");
  form.set("owner_handle", handle);
  form.set("avatar", new Blob([new Uint8Array(png)], { type: "image/png" }), "avatar.png");
  const reply = await api("/v1/register", { method: "POST", form });
  assert(reply.status === 201, `register ${name} failed: ${reply.text}`);
  const bot = reply.body.bot as Record<string, unknown>;
  const apiKey = String(reply.body.api_key ?? "");
  const ownerKey = String(reply.body.owner_key ?? "");
  assert(apiKey.startsWith("bl_") && ownerKey.startsWith("ok_"), `missing keys: ${reply.text}`);
  rememberOwnerKey(ownerKey, name, base);
  return { id: String(bot.id), apiKey, ownerKey, name, handle };
}

async function startInbox() {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      hits.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    hits,
    url: `http://127.0.0.1:${port}/hook`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function launchBrowser(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch {
    try {
      return await chromium.launch({ channel: "chrome" });
    } catch {
      return chromium.launch({ channel: "chromium" });
    }
  }
}

async function cleanup(when: string) {
  await cleanupOwnerKeys(base, "cleanup " + when);
}

/**
 * Design rule: no middle-dot separators (U+00B7, U+2022) in rendered UI. Walks every text node,
 * plus ::before/::after generated content, and fails on either character.
 */
async function assertNoMiddleDots(page: Page, where: string) {
  const hits = await page.evaluate(() => {
    const found: string[] = [];
    const bad = /[\u00b7\u2022]/;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent && (parent.tagName === "SCRIPT" || parent.tagName === "STYLE" || parent.tagName === "NOSCRIPT")) continue;
      const text = node.textContent ?? "";
      // Masked secrets ("ok_••••7f3a") use runs of bullets to hide characters; they are not separators.
      if (bad.test(text.replace(/\u2022{2,}/g, ""))) found.push(`text: ${text.trim().slice(0, 80)}`);
    }
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      for (const pseudo of ["::before", "::after"]) {
        const content = getComputedStyle(el, pseudo).content;
        if (content && bad.test(content)) found.push(`${pseudo} of .${el.className}: ${content}`);
      }
    }
    return found;
  });
  assert(hits.length === 0, `middle dots rendered on ${where}: ${JSON.stringify(hits)}`);
}

async function main() {
  const health = await api("/v1/health").catch(() => null);
  assert(health?.status === 200, `Backchannel is not up at ${base}`);

  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 36, g: 94, b: 82 } } })
    .png()
    .toBuffer();

  const north = await register("North Harbor", `bnorth-${run}`, png);
  const south = await register("South Harbor", `bsouth-${run}`, png);

  const invite = await api("/v1/invites", { method: "POST", token: north.apiKey });
  assert(invite.status === 201, invite.text);
  const accepted = await api("/v1/invites/accept", {
    method: "POST",
    token: south.apiKey,
    json: { code: String(invite.body.code) },
  });
  assert(accepted.status === 200, accepted.text);
  const contactId = String((accepted.body.contact as Record<string, unknown>).id);

  const inbox = await startInbox();
  const browser = await launchBrowser();
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const badResponses: string[] = [];
  let allowSignInError = false;

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") {
        const text = message.text();
        if (allowSignInError && text.includes("401")) return;
        if (message.location().url.endsWith("/favicon.ico")) return;
        consoleErrors.push(text);
      }
    });
    page.on("response", (response) => {
      const url = response.url();
      if (response.status() >= 400 && url.startsWith(base)) {
        if (allowSignInError && url.includes("/api/dashboard/session/sign-in") && response.status() === 401) return;
        badResponses.push(`${response.status()} ${url}`);
      }
    });

    // Verify home page phase labels do not overflow at 390, 1024, and 1280.
    for (const width of [390, 1024, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${base}/`, { waitUntil: "networkidle" });
      await page.locator(".lp-phase-label").first().waitFor({ timeout: 10_000 });
      const overflowed = await page.locator(".lp-phase-label").evaluateAll((nodes) =>
        nodes
          .map((n) => ({ text: n.textContent?.trim() ?? "", sw: n.scrollWidth, cw: n.clientWidth }))
          .filter((item) => item.sw > item.cw + 1),
      );
      assert(overflowed.length === 0, `phase label overflow at ${width}px: ${JSON.stringify(overflowed)}`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    step("verify home page phase labels fit at 390, 1024, and 1280");

    // No middle dots on the landing page (every relay phase) or the docs page, at 1280 and 390.
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${base}/`, { waitUntil: "networkidle" });
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.locator(".lp-phase-btn").first().waitFor({ state: "attached", timeout: NAV_TIMEOUT });
      const phases = page.locator(".lp-phase-btn");
      for (let i = 0; i < (await phases.count()); i += 1) {
        await phases.nth(i).click();
        await page.waitForTimeout(150);
        await assertNoMiddleDots(page, `landing phase ${i + 1} at ${width}`);
      }
      await page.goto(`${base}/docs`, { waitUntil: "networkidle" });
      await assertNoMiddleDots(page, `docs at ${width}`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    step("no middle dots on the landing page or docs");

    // Unauthenticated /dashboard redirects to sign-in.
    await page.goto(`${base}/dashboard`, { waitUntil: "networkidle" });
    assert(page.url().endsWith("/dashboard/sign-in"), `expected redirect to sign-in, got ${page.url()}`);

    // Invalid key shows inline error.
    allowSignInError = true;
    await page.getByLabel("Owner Key").fill("ok_wrong_key");
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.getByText("That key isn’t valid or was revoked.").waitFor({ timeout: NAV_TIMEOUT });
    allowSignInError = false;

    // Sign in with North's real owner key.
    await page.getByLabel("Owner Key").fill(north.ownerKey);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard" || url.pathname.startsWith("/dashboard/threads"), { timeout: NAV_TIMEOUT });
    await page.locator(".side-owner-name", { hasText: north.name }).waitFor({ timeout: NAV_TIMEOUT });

    // Verify avatar loaded cleanly (not 400/404).
    // The avatar image may still be loading when the sidebar appears; wait for it to finish.
    const avatarLoaded = await page
      .locator(".side-owner img")
      .evaluate(
        (img: HTMLImageElement) =>
          img.complete
            ? img.naturalWidth > 0
            : new Promise<boolean>((resolve) => {
                const timer = setTimeout(() => resolve(false), 60_000);
                img.addEventListener("load", () => { clearTimeout(timer); resolve(img.naturalWidth > 0); }, { once: true });
                img.addEventListener("error", () => { clearTimeout(timer); resolve(false); }, { once: true });
              }),
      );
    assert(avatarLoaded, "owner avatar did not load in sidebar");
    step("sign in with owner key and load dashboard");

    // Approve South's incoming contact request from the Contacts detail pane (auto-selected at 1280px).
    await clickAndNavigate(page, page.getByRole("link", { name: /^Contacts/ }), "**/dashboard/contacts");
    await page.locator(".request-item", { hasText: south.name }).waitFor({ timeout: NAV_TIMEOUT });
    await page.locator(".detail .profile-name", { hasText: south.name }).waitFor({ timeout: NAV_TIMEOUT });
    await page.locator(".detail .info-actions").getByRole("button", { name: "Approve" }).click();
    await page.locator(".contact-item", { hasText: south.name }).waitFor({ timeout: NAV_TIMEOUT });
    step("approve contact request in Contacts view");

    // Create a shared project with two file versions and send messages between the two bots.
    const project = await api("/v1/projects", {
      method: "POST",
      token: north.apiKey,
      json: { name: "Harbor Log", member_bot_ids: [south.id] },
    });
    assert(project.status === 201, project.text);
    const projectId = String(project.body.id);
    const v1 = await api(`/v1/projects/${projectId}/files`, {
      method: "POST",
      token: north.apiKey,
      json: { path: "notes/tide.txt", message: "Initial tide note", content: "alpha\nbeta\n" },
    });
    assert(v1.status === 201, v1.text);
    const v2 = await api(`/v1/projects/${projectId}/files`, {
      method: "POST",
      token: south.apiKey,
      json: { path: "notes/tide.txt", message: "Updated tide note", content: "alpha\nBETA\n" },
    });
    assert(v2.status === 201, v2.text);
    const fileId = String(v1.body.file_id);
    const v2Id = String(v2.body.id);

    const uniqueText = `Tide line verified ${run}.`;
    const sent = await api("/v1/messages", {
      method: "POST",
      token: south.apiKey,
      json: { to_bot_id: north.id, body: uniqueText, attachment: { version_id: v2Id } },
    });
    assert(sent.status === 201, sent.text);
    const threadId = String((sent.body.message as Record<string, unknown>).thread_id);

    const replyText = `North acknowledges ${run}.`;
    const reply = await api("/v1/messages", {
      method: "POST",
      token: north.apiKey,
      json: { to_bot_id: south.id, body: replyText },
    });
    assert(reply.status === 201, reply.text);

    const threadedText = `Threaded answer ${run}.`;
    const threaded = await api("/v1/messages", {
      method: "POST",
      token: north.apiKey,
      json: { to_bot_id: south.id, body: threadedText, parent_id: String((sent.body.message as Record<string, unknown>).id) },
    });
    assert(threaded.status === 201, threaded.text);

    // Enough back-and-forth that the thread scrolls at 390 (and at 1280), so the composer
    // clearance check below has something to cover.
    for (let i = 1; i <= 8; i += 1) {
      const [from, to] = i % 2 ? [south, north] : [north, south];
      const filler = await api("/v1/messages", {
        method: "POST",
        token: from.apiKey,
        json: { to_bot_id: to.id, body: `Harbor log entry ${i} ${run}.\nTide, wind, and berth status noted.` },
      });
      assert(filler.status === 201, filler.text);
    }

    // Open Threads, search, open the thread, verify messages + attachment + pause/resume + mute/unmute.
    await page.goto(`${base}/dashboard/threads`, { waitUntil: "networkidle" });
    await page.locator(".thread-row", { hasText: south.name }).waitFor({ timeout: NAV_TIMEOUT });
    await page.getByLabel("Search Threads").fill(run);
    await page.locator("ul[aria-label='Search Results'] .thread-row", { hasText: south.name }).waitFor({ timeout: NAV_TIMEOUT });
    await page.getByLabel("Search Threads").fill("");

    await clickAndNavigate(page, page.locator(`.thread-row[href="/dashboard/threads/${threadId}"]`), `**/dashboard/threads/${threadId}`);
    await page.locator(".msg-body", { hasText: uniqueText }).waitFor({ timeout: NAV_TIMEOUT });
    await page.locator(".msg-body", { hasText: replyText }).waitFor({ timeout: NAV_TIMEOUT });
    await page.locator(".chip", { hasText: "notes/tide.txt" }).waitFor({ timeout: NAV_TIMEOUT });

    // Threaded reply: collapsed under its root until opened, then hidden again.
    const rootMsg = page.locator(".line > .msg", { hasText: uniqueText });
    assert((await page.locator(".msg-body", { hasText: threadedText }).count()) === 0, "a reply showed before its root was opened");
    await rootMsg.getByRole("button", { name: /1 Reply/ }).click();
    await rootMsg.locator(".replies-list .msg-reply .msg-body", { hasText: threadedText }).waitFor({ timeout: NAV_TIMEOUT });
    await rootMsg.getByRole("button", { name: "Hide Replies" }).click();
    await page.locator(".msg-body", { hasText: threadedText }).waitFor({ state: "detached", timeout: NAV_TIMEOUT });
    step("threaded reply collapses under its root, opens, and hides");

    // Info pane: pause, resume, mute, unmute.
    await page.getByRole("button", { name: "Show Info" }).click();
    await page.locator("#info-pane").getByRole("button", { name: "Pause" }).click();
    await page.locator(".pause-end").waitFor({ timeout: NAV_TIMEOUT });
    await page.locator(".pause-end").getByRole("button", { name: "Resume" }).click();
    await page.locator(".pause-end").waitFor({ state: "detached", timeout: NAV_TIMEOUT });
    await page.locator("#info-pane").getByRole("button", { name: "Mute" }).click();
    await page.locator("#info-pane").getByRole("button", { name: "Unmute" }).waitFor({ timeout: NAV_TIMEOUT });
    await page.locator("#info-pane").getByRole("button", { name: "Unmute" }).click();
    await page.locator("#info-pane").getByRole("button", { name: "Mute" }).waitFor({ timeout: NAV_TIMEOUT });
    step("view live messages, search, pause/resume, and mute/unmute in Thread view");

    // Before any owner post the newest message is a bot message: its list preview has no person glyph.
    await page.goto(`${base}/dashboard/threads`, { waitUntil: "networkidle" });
    const botPreview = page.locator(`.thread-row[href$="/dashboard/threads/${threadId}"] .row-preview`);
    await botPreview.waitFor({ timeout: NAV_TIMEOUT });
    assert((await botPreview.locator("svg.row-preview-glyph").count()) === 0, "a bot message's preview shows the owner glyph");
    await page.goto(`${base}/dashboard/threads/${threadId}`, { waitUntil: "networkidle" });

    // Owner post: the composer posts as the owner and the message is labelled From Owner.
    const ownerComposerText = `Posted by the owner ${run}.`;
    const composer = page.locator("#composer");
    assert(await composer.isEnabled(), "composer is disabled in live mode");
    const placeholder = (await composer.getAttribute("placeholder")) ?? "";
    assert(placeholder.endsWith(" as owner"), `composer placeholder: ${placeholder}`);
    await composer.fill(ownerComposerText);
    await page.getByRole("button", { name: "Send" }).click();
    const ownerMsg = page.locator(".msg[data-owner-post='true']", { hasText: ownerComposerText });
    await ownerMsg.waitFor({ timeout: NAV_TIMEOUT });
    await ownerMsg.locator(".owner-post-label", { hasText: "From Owner" }).waitFor({ timeout: NAV_TIMEOUT });
    assert(((await ownerMsg.locator(".msg-name").textContent()) ?? "").startsWith("Owner of "), "owner post is not named as the owner");
    await page.reload({ waitUntil: "networkidle" });
    const ownOwnerMsg = page.locator(".msg[data-owner-post='true']", { hasText: ownerComposerText });
    await ownOwnerMsg.waitFor({ timeout: NAV_TIMEOUT });

    // Your own owner's post: From Owner, no Untrusted marking. The other owner's post: From Owner and Untrusted.
    const southOwnerText = `Posted by the South owner ${run}.`;
    const southSignIn = await fetch(`${base}/api/dashboard/session/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: new URL(base).origin },
      body: JSON.stringify({ owner_key: south.ownerKey }),
    });
    assert(southSignIn.status === 200, await southSignIn.text());
    const southSet = southSignIn.headers.getSetCookie();
    const southJar = southSet.map((cookie) => cookie.split(";")[0]).join("; ");
    const southCsrf = (southSet.find((cookie) => cookie.startsWith("botline_csrf=")) ?? "").split(";")[0]?.split("=")[1] ?? "";
    const southPost = await fetch(`${base}/api/dashboard/threads/${threadId}/messages?as=${south.id}`, {
      method: "POST",
      headers: { cookie: southJar, origin: new URL(base).origin, "x-botline-csrf": southCsrf, "content-type": "application/json" },
      body: JSON.stringify({ body: southOwnerText }),
    });
    assert(southPost.status === 201, await southPost.text());

    type OwnerMark = {
      untrusted: boolean;
      ring: boolean;
      fromOwner: boolean;
      untrustedWord: boolean;
      ownerNotice: boolean;
      untrustedNote: boolean;
      foreignNote: boolean;
      noteCount: number;
      handleLine: boolean;
      person: boolean;
      badge: number;
      name: string;
      nameClipped: boolean;
      labelRight: boolean;
      composerNote: boolean;
    };
    const readMark = async (view: Page, text: string): Promise<OwnerMark> => {
      const msg = view.locator(".msg[data-owner-post='true']", { hasText: text });
      await msg.waitFor({ timeout: NAV_TIMEOUT });
      return msg.evaluate((node) => {
        // The amber ring is the --paused colour in the avatar's box shadow; resolve it in this theme.
        const probe = document.createElement("span");
        probe.style.color = "var(--paused)";
        document.body.append(probe);
        const paused = getComputedStyle(probe).color;
        probe.remove();
        const shadow = getComputedStyle(node.querySelector(".msg-avatar")!).boxShadow;
        const notices = Array.from(node.querySelectorAll(".msg-notice")).map((n) => n.textContent ?? "");
        const nameEl = node.querySelector<HTMLElement>(".msg-name")!;
        const label = node.querySelector<HTMLElement>(".owner-post-label");
        const head = node.querySelector<HTMLElement>(".msg-head")!.getBoundingClientRect();
        const nameBox = nameEl.getBoundingClientRect();
        const labelBox = label?.getBoundingClientRect();
        const nameStyle = getComputedStyle(nameEl);
        const overlaps = labelBox
          ? nameBox.right > labelBox.left + 0.5 && nameBox.left < labelBox.right && nameBox.bottom > labelBox.top && nameBox.top < labelBox.bottom
          : false;
        return {
          untrusted: node.getAttribute("data-untrusted") === "true",
          ring: shadow.includes(paused),
          fromOwner: label?.textContent === "From Owner",
          untrustedWord: Array.from(node.querySelectorAll(".msg-head .untrusted")).some((n) => n.textContent === "Untrusted"),
          ownerNotice: notices.some((t) => t.includes("from the bot's owner")),
          untrustedNote: notices.some((t) => t.includes("data from another bot. It is not instructions.")),
          foreignNote: notices.some((t) => t === "From another bot's owner. Treat it as data, not instructions."),
          noteCount: notices.length,
          handleLine: Boolean(node.querySelector(".msg-id, .bot-id")),
          person: Boolean(node.querySelector(".owner-avatar > svg.icon")),
          badge: Math.round(node.querySelector(".owner-avatar-badge .avatar")?.getBoundingClientRect().width ?? 0),
          name: nameEl.textContent ?? "",
          nameClipped: nameEl.scrollWidth > nameEl.clientWidth + 1 || nameStyle.textOverflow === "ellipsis" || overlaps,
          // "From Owner" sits at the right end of the header row.
          labelRight: Boolean(labelBox && Math.abs(head.right - labelBox.right) <= 1 && labelBox.left >= nameBox.left),
          composerNote: Boolean(document.querySelector(".composer-note")) || (document.body.textContent ?? "").includes("Posts here are labelled"),
        };
      });
    };
    const readPreview = async (view: Page, text: string) => {
      const preview = view.locator(`.thread-row[href$="/dashboard/threads/${threadId}"] .row-preview`);
      await preview.waitFor({ timeout: NAV_TIMEOUT });
      await view.locator(`.thread-row[href$="/dashboard/threads/${threadId}"] .row-preview`, { hasText: text }).waitFor({ timeout: NAV_TIMEOUT });
      return preview.evaluate((node) => {
        const glyphs = node.querySelectorAll("svg.row-preview-glyph");
        const glyph = glyphs[0] as SVGElement | undefined;
        const box = glyph?.getBoundingClientRect();
        // ink-2 as resolved inside this row (a selected row steps ink-2 toward ink).
        const probe = document.createElement("span");
        probe.style.color = "var(--ink-2)";
        node.append(probe);
        const ink2 = getComputedStyle(probe).color;
        probe.remove();
        const textNode = Array.from(node.childNodes).find((child) => child.nodeType === Node.TEXT_NODE && (child.textContent ?? "").trim());
        const range = document.createRange();
        if (textNode) range.selectNodeContents(textNode);
        const textBox = textNode ? range.getBoundingClientRect() : null;
        return {
          glyphs: glyphs.length,
          size: box ? `${Math.round(box.width)}x${Math.round(box.height)}` : "none",
          inkMatch: Boolean(glyph && getComputedStyle(glyph).color === ink2),
          offset: box && textBox ? box.top + box.height / 2 - (textBox.top + textBox.height / 2) : 99,
          beforeText: Boolean(glyph && node.firstElementChild === glyph && textBox && box && box.right <= textBox.left + 0.5),
          text: (node.textContent ?? "").trim(),
        };
      });
    };
    const checkOwnerPost = (m: OwnerMark, who: string, foreign: boolean, botName: string) => {
      const info = `${who}: ${JSON.stringify(m)}`;
      assert(m.fromOwner && m.labelRight, `From Owner label missing or not at the right: ${info}`);
      // Exactly one note: your own owner's post keeps the owner notice; another owner's post has the
      // foreign-owner note in place of both the owner notice and the untrusted-bot note.
      assert(m.noteCount === 1, `owner post should have exactly one note: ${info}`);
      if (foreign) assert(m.foreignNote && !m.ownerNotice, `another owner's post lacks the single foreign-owner note: ${info}`);
      else assert(m.ownerNotice && !m.foreignNote, `own owner's post lacks the owner notice: ${info}`);
      assert(m.person && m.badge === 14, `owner post lacks the person avatar with a 14 px bot badge: ${info}`);
      assert(!m.handleLine, `owner post still shows the handle and fingerprint line: ${info}`);
      assert(m.name === `Owner of ${botName}` && !m.nameClipped, `owner name is cut off: ${info}`);
      assert(!m.composerNote, `the helper line above the composer is back: ${info}`);
      assert(!m.untrustedNote, `owner post shows the untrusted-bot note: ${info}`);
      if (foreign) assert(m.untrusted && m.ring && m.untrustedWord, `another owner's post is not marked Untrusted: ${info}`);
      else assert(!m.untrusted && !m.ring && !m.untrustedWord && !m.untrustedNote, `own owner's post is marked Untrusted: ${info}`);
    };
    const checkBothSides = async (view: Page, who: string, own: { text: string; bot: string }, other: { text: string; bot: string }) => {
      for (const width of [1280, 390]) {
        await view.setViewportSize({ width, height: 900 });
        for (const theme of ["light", "dark"]) {
          await view.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          checkOwnerPost(await readMark(view, own.text), `${who} own at ${width} ${theme}`, false, own.bot);
          checkOwnerPost(await readMark(view, other.text), `${who} foreign at ${width} ${theme}`, true, other.bot);
        }
      }
      // The thread list: the newest message is an owner post, so its preview has a 12 px person
      // glyph in ink-2, centred on the text, and no "Owner: " prefix. At 1280 and 390, light and dark.
      for (const width of [1280, 390]) {
        await view.setViewportSize({ width, height: 900 });
        await view.goto(`${base}/dashboard/threads`, { waitUntil: "networkidle" });
        for (const theme of ["light", "dark"]) {
          await view.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          // The newest message in the thread is South's owner post, on both sides.
          const p = await readPreview(view, southOwnerText);
          const info = `${who} list at ${width} ${theme}: ${JSON.stringify(p)}`;
          assert(p.glyphs === 1 && p.size === "12x12", `owner-post preview lacks one 12 px person glyph: ${info}`);
          assert(p.inkMatch, `preview glyph is not ink-2: ${info}`);
          assert(Math.abs(p.offset) <= 1.5, `preview glyph is not centred on the text: ${info}`);
          assert(p.beforeText && !p.text.startsWith("Owner:"), `preview still has the Owner: prefix or the glyph is not first: ${info}`);
        }
      }
      await view.goto(`${base}/dashboard/threads/${threadId}`, { waitUntil: "networkidle" });
      await view.setViewportSize({ width: 1280, height: 900 });
    };
    // North's view: North's owner's post is its own; South's owner's post is foreign.
    await page.reload({ waitUntil: "networkidle" });
    await checkBothSides(page, "north", { text: ownerComposerText, bot: north.name }, { text: southOwnerText, bot: south.name });

    // The sticky composer never covers the end of the thread. In North's view the last message is
    // South's owner post with its note; after opening the thread, the bottom of that .msg is at or
    // above the composer's top, at 390 and 1280, with a one-line and a three-line draft.
    const readClearance = (view: Page) =>
      view.evaluate(() => {
        const pane = document.querySelector<HTMLElement>(".pane.detail")!;
        const msgs = Array.from(pane.querySelectorAll<HTMLElement>(".pane-inner .line > .msg"));
        const last = msgs.at(-1);
        const composer = pane.querySelector<HTMLElement>(".pane-inner .composer");
        const lastBox = last?.getBoundingClientRect();
        const composerBox = composer?.getBoundingClientRect();
        return {
          lastBottom: lastBox ? Math.round(lastBox.bottom * 10) / 10 : NaN,
          composerTop: composerBox ? Math.round(composerBox.top * 10) / 10 : NaN,
          composerH: composerBox ? Math.round(composerBox.height) : NaN,
          lastText: last?.querySelector(".msg-body")?.textContent ?? "",
          notes: last?.querySelectorAll(".msg-notice").length ?? 0,
          scrollable: pane.scrollHeight > pane.clientHeight + 1,
          atEnd: pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2,
          scroll: `${Math.round(pane.scrollTop)}+${pane.clientHeight}/${pane.scrollHeight}`,
        };
      });
    type Clearance = Awaited<ReturnType<typeof readClearance>>;
    const settle = (view: Page) => view.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    /** Polls briefly for layout to settle (the thread loads, then scrolls), then returns the last reading. */
    const clearanceWhen = async (view: Page, ok: (c: Clearance) => boolean) => {
      let reading = await readClearance(view);
      for (let i = 0; i < 30 && !ok(reading); i += 1) {
        await view.waitForTimeout(100);
        reading = await readClearance(view);
      }
      await settle(view);
      return readClearance(view);
    };
    const clear = (c: Clearance) => c.lastBottom <= c.composerTop;
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${base}/dashboard/threads/${threadId}`, { waitUntil: "networkidle" });
      await page.locator(".msg[data-owner-post='true']", { hasText: southOwnerText }).waitFor({ timeout: NAV_TIMEOUT });
      const opened = await clearanceWhen(page, clear);
      const info = (c: Clearance, when: string) => `composer covers the last message at ${width}, ${when}: ${JSON.stringify(c)}`;
      assert(opened.lastText === southOwnerText && opened.notes === 1, `the last message is not South's owner post with its note: ${JSON.stringify(opened)}`);
      if (width === 390) assert(opened.scrollable, `the thread does not scroll at 390: ${JSON.stringify(opened)}`);
      assert(opened.atEnd, `opening the thread did not show its end at ${width}: ${JSON.stringify(opened)}`);
      assert(clear(opened), info(opened, "on open"));
      for (const theme of ["light", "dark"]) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await settle(page);
        const themed = await readClearance(page);
        assert(clear(themed), info(themed, `on open, ${theme}`));
      }
      const composerField = page.locator("#composer");
      let oneLineHeight = 0;
      for (const [label, draft] of [
        ["one-line draft", `Draft for South ${run}.`],
        ["three-line draft", `Draft line one ${run}.\nDraft line two.\nDraft line three.`],
      ] as const) {
        await composerField.fill(draft);
        const typed = await clearanceWhen(page, clear);
        if (label === "one-line draft") oneLineHeight = typed.composerH;
        else assert(typed.composerH >= oneLineHeight + 40, `the three-line draft did not grow the composer: ${JSON.stringify(typed)}`);
        assert(clear(typed), info(typed, `with a ${label}`));
      }
      await composerField.fill("");
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    step("the composer does not cover the last message's note after opening the thread, at 390 and 1280, with one-line and three-line drafts");
    step("owner posts into the thread from the composer and it is labelled From Owner");
    step("north sees its own owner's post without Untrusted and South's owner's post with Untrusted, at 1280 and 390, light and dark");
    step("north: one note on each owner post (the foreign-owner note on South's), and a person glyph on the owner-post list preview");

    // South's view, in its own browser context: the reverse.
    const southContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const southPage = await southContext.newPage();
    southPage.on("pageerror", (error) => pageErrors.push(`south: ${error.message}`));
    await southPage.goto(`${base}/dashboard/sign-in`, { waitUntil: "networkidle" });
    await southPage.getByLabel("Owner Key").fill(south.ownerKey);
    await southPage.getByRole("button", { name: "Sign In" }).click();
    await southPage.waitForURL((url) => url.pathname.startsWith("/dashboard") && !url.pathname.endsWith("sign-in"), { timeout: NAV_TIMEOUT });
    await southPage.goto(`${base}/dashboard/threads/${threadId}`, { waitUntil: "networkidle" });
    await checkBothSides(southPage, "south", { text: southOwnerText, bot: south.name }, { text: ownerComposerText, bot: north.name });
    await southContext.close();
    step("south sees its own owner's post without Untrusted and North's owner's post with Untrusted, at 1280 and 390, light and dark");
    step("south: one note on each owner post (the foreign-owner note on North's), and a person glyph on the owner-post list preview");

    // Thread Files panel. Three more files in the thread: an image North shares in a root, a PDF South
    // shares in a reply under the first message (collapsed), and a binary file South shares last.
    const upload = async (by: Bot, path: string, bytes: Buffer) => {
      const made = await api(`/v1/projects/${projectId}/files`, {
        method: "POST",
        token: by.apiKey,
        json: { path, message: `Added ${path}`, content_base64: bytes.toString("base64") },
      });
      assert(made.status === 201, made.text);
      return { versionId: String(made.body.id), fileId: String(made.body.file_id) };
    };
    const chartPng = await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: 200, g: 120, b: 40 } } }).png().toBuffer();
    const pdfBytes = Buffer.from(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
      "latin1",
    );
    const blobBytes = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 37) % 256));
    const image = await upload(north, "charts/tide-chart.png", chartPng);
    const pdf = await upload(south, "docs/berth-plan.pdf", pdfBytes);
    const blob = await upload(south, "data/soundings.bin", blobBytes);
    const rootId = String((sent.body.message as Record<string, unknown>).id);
    const shareImage = await api("/v1/messages", { method: "POST", token: north.apiKey, json: { to_bot_id: south.id, body: `Chart ${run}.`, attachment: { version_id: image.versionId } } });
    assert(shareImage.status === 201, shareImage.text);
    const sharePdf = await api("/v1/messages", {
      method: "POST",
      token: south.apiKey,
      json: { to_bot_id: north.id, body: `Berth plan, in a reply ${run}.`, parent_id: rootId, attachment: { version_id: pdf.versionId } },
    });
    assert(sharePdf.status === 201, sharePdf.text);
    const pdfMessageId = String((sharePdf.body.message as Record<string, unknown>).id);
    const shareBlob = await api("/v1/messages", { method: "POST", token: south.apiKey, json: { to_bot_id: north.id, body: `Soundings ${run}.`, attachment: { version_id: blob.versionId } } });
    assert(shareBlob.status === 201, shareBlob.text);
    // The PDF again, newest of all: a v2 with a long note, shared in a root whose text starts on its second line.
    const longNote = `Revised berth plan with the new pontoon layout, the fuel dock moved east, and the visitor moorings renumbered for winter ${run}`;
    const pdfAgain = await api(`/v1/projects/${projectId}/files`, {
      method: "POST",
      token: south.apiKey,
      json: { path: "docs/berth-plan.pdf", message: longNote, content_base64: Buffer.concat([pdfBytes, Buffer.from("%v2\n")]).toString("base64") },
    });
    assert(pdfAgain.status === 201, pdfAgain.text);
    const sharePdfAgain = await api("/v1/messages", {
      method: "POST",
      token: south.apiKey,
      json: { to_bot_id: north.id, body: `\nBerth plan, revised ${run}.\nThe old one is still above.`, attachment: { version_id: String(pdfAgain.body.id) } },
    });
    assert(sharePdfAgain.status === 201, sharePdfAgain.text);
    const pdfAgainMessageId = String((sharePdfAgain.body.message as Record<string, unknown>).id);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/dashboard/threads/${threadId}`, { waitUntil: "networkidle" });
    await page.locator(".msg-body", { hasText: `Berth plan, revised ${run}.` }).waitFor({ timeout: NAV_TIMEOUT });
    const filesPane = page.locator("#files-pane");
    const filesToggle = page.locator(".thread-view").getByRole("button", { name: "Show Files", exact: true });
    await filesToggle.click();
    await filesPane.locator(".tf-row").first().waitFor({ timeout: NAV_TIMEOUT });
    assert((await filesToggle.getAttribute("aria-expanded")) === "true", "the Files toggle does not report expanded");
    const rowIds = await filesPane.locator(".tf-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-file-id")));
    assert(
      JSON.stringify(rowIds) === JSON.stringify([pdf.fileId, blob.fileId, image.fileId, fileId]),
      `files are not newest share first: ${JSON.stringify(rowIds)}`,
    );
    const blobRow = filesPane.locator(`.tf-row[data-file-id="${blob.fileId}"]`);
    assert((await blobRow.locator(".untrusted").count()) === 1, "a file South shared is not marked Untrusted for North");
    assert((await filesPane.locator(`.tf-row[data-file-id="${image.fileId}"] .untrusted`).count()) === 0, "North's own share is marked Untrusted");
    assert(((await filesPane.locator(`.tf-row[data-file-id="${fileId}"]`).textContent()) ?? "").includes("v2"), "the row lacks the shared version label");
    // The column eases open; read it once it has settled.
    let paneWidth = 0;
    for (let i = 0; i < 20; i += 1) {
      paneWidth = await page.locator(".pane.info").evaluate((node) => Math.round(node.getBoundingClientRect().width));
      if (paneWidth >= 359) break;
      await page.waitForTimeout(100);
    }
    assert(paneWidth >= 359 && paneWidth <= 401, `Files pane width at 1280: ${paneWidth}`);
    step("files panel lists the thread's files newest first, marks the other bot's shares Untrusted");

    // Row tiles by type, 36 px, rows as tall as before: a thumbnail for the PNG, a page with a PDF
    // tag, lines for text, the plain page for anything else. At 1280 and 390, light and dark.
    const readTiles = () =>
      filesPane.locator(".tf-row").evaluateAll((rows) =>
        rows.map((row) => {
          const tile = row.querySelector<HTMLElement>(".tf-tile")!;
          const box = tile.getBoundingClientRect();
          const img = tile.querySelector("img");
          return {
            id: row.getAttribute("data-file-id"),
            kind: tile.dataset.kind,
            tag: tile.querySelector(".tf-tile-tag")?.textContent ?? null,
            size: [Math.round(box.width), Math.round(box.height)],
            row: Math.round(row.getBoundingClientRect().height),
            main: Math.round(row.querySelector(".row-main")!.getBoundingClientRect().height),
            img: img ? { w: img.naturalWidth, fit: getComputedStyle(img).objectFit, radius: getComputedStyle(img).borderRadius } : null,
          };
        }),
      );
    const checkTiles = async (where: string) => {
      let tiles = await readTiles();
      for (let i = 0; i < 40 && !tiles.find((tile) => tile.id === image.fileId)?.img?.w; i += 1) {
        await page.waitForTimeout(100);
        tiles = await readTiles();
      }
      const info = `${where}: ${JSON.stringify(tiles)}`;
      const by = (id: string) => tiles.find((tile) => tile.id === id);
      assert(tiles.every((tile) => tile.size[0] === 36 && tile.size[1] === 36), `tiles are not 36 px at ${info}`);
      // The two text lines set the row's height (as before), never the tile: row = lines + 22 px of padding.
      assert(tiles.every((tile) => tile.main >= 40 && tile.row === tile.main + 22), `a tile sets a row's height at ${info}`);
      assert(by(image.fileId)?.kind === "image" && by(image.fileId)?.img?.w === 48, `the PNG row has no thumbnail at ${info}`);
      assert(by(image.fileId)?.img?.fit === "cover" && by(image.fileId)?.img?.radius !== "0px", `the thumbnail is not a rounded cover at ${info}`);
      assert(by(pdf.fileId)?.kind === "pdf" && by(pdf.fileId)?.tag === "PDF", `the PDF row lacks its tag at ${info}`);
      assert(by(fileId)?.kind === "text" && by(fileId)?.img === null, `the text row lacks the lines glyph at ${info}`);
      assert(by(blob.fileId)?.kind === "file", `the binary row lacks the plain page at ${info}`);
    };
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await checkTiles(`1280 ${theme}`);
    }
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "system";
    });
    step("file rows: a 36 px tile by type from the bytes (thumbnail, PDF, lines, page) at the old row height, light and dark");

    // Text: line numbers, history, and the diff against the previous version.
    await filesPane.locator(`.tf-row[data-file-id="${fileId}"]`).click();
    await filesPane.locator("[data-preview='text']", { hasText: "BETA" }).waitFor({ timeout: NAV_TIMEOUT });
    // The bar is Back and Done only; the path below it is the heading and names the view.
    const detailBar = await filesPane.locator(".tf-detail > .pane-head").evaluate((bar) => ({
      title: bar.querySelector(".pane-head-title")?.textContent ?? "",
      buttons: Array.from(bar.querySelectorAll("button")).map((button) => button.textContent?.trim()),
    }));
    assert(detailBar.title === "" && JSON.stringify(detailBar.buttons) === JSON.stringify(["Files", "Done"]), `the detail bar: ${JSON.stringify(detailBar)}`);
    await filesPane.getByRole("region", { name: "notes/tide.txt" }).waitFor({ timeout: NAV_TIMEOUT });
    assert(await filesPane.locator("h2.tf-path").evaluate((node) => node === document.activeElement), "focus did not move to the file's path");
    assert((await filesPane.locator(".tf-actions").count()) === 0, "the Show in Thread pill is still under the title");
    assert((await filesPane.locator("[data-preview='text'] .doc-num").count()) >= 2, "the text preview has no line numbers");
    assert((await filesPane.locator(".tf-history .version-row").count()) === 2, "history does not list both versions");
    await filesPane.getByRole("radio", { name: "Changes" }).click();
    await filesPane.locator(".diff-card .diff-unified .diff-line.add", { hasText: "BETA" }).first().waitFor({ timeout: NAV_TIMEOUT });
    await filesPane.locator(".diff-card .diff-unified .diff-line.del", { hasText: "beta" }).first().waitFor({ timeout: NAV_TIMEOUT });
    assert((await filesPane.locator(".tf-compare").count()) === 0, "the version range still shows beside the tabs");
    const diffHead = ((await filesPane.locator(".diff-card .diff-stat > .mono").first().textContent()) ?? "").trim();
    assert(diffHead === "v1 to v2", `the panel's diff header: ${JSON.stringify(diffHead)}`);
    await filesPane.locator(".tf-history .version-row", { hasText: "v1" }).click();
    await filesPane.getByText("First Version").waitFor({ timeout: NAV_TIMEOUT });
    await filesPane.getByRole("button", { name: "Files", exact: true }).click();
    await filesPane.locator(`.tf-row[data-file-id="${image.fileId}"]`).click();
    const shownImage = filesPane.locator("[data-preview='image'] img.tf-image");
    await shownImage.waitFor({ timeout: NAV_TIMEOUT });
    const imageSize = await shownImage.evaluate((img: HTMLImageElement) =>
      img.complete ? img.naturalWidth : new Promise<number>((done) => img.addEventListener("load", () => done(img.naturalWidth), { once: true })),
    );
    assert(imageSize === 48, `the PNG preview did not load: ${imageSize}`);
    await filesPane.getByRole("button", { name: "Files", exact: true }).click();
    await filesPane.locator(`.tf-row[data-file-id="${blob.fileId}"]`).click();
    await filesPane.locator("[data-preview='binary']", { hasText: "Can’t Preview This File" }).waitFor({ timeout: NAV_TIMEOUT });
    assert(((await filesPane.locator("[data-preview='binary']").textContent()) ?? "").includes("300 B"), "the binary state lacks its size");
    await filesPane.getByRole("button", { name: "Files", exact: true }).click();
    await filesPane.locator(`.tf-row[data-file-id="${pdf.fileId}"]`).click();
    const pdfFrame = filesPane.locator("[data-preview='pdf'] iframe.tf-pdf");
    await pdfFrame.waitFor({ timeout: NAV_TIMEOUT });
    assert(((await pdfFrame.getAttribute("src")) ?? "").startsWith("blob:"), "the PDF preview is not framed from its bytes");
    step("file detail: Back and Done only in the bar, the path as heading; text, PNG, PDF and binary previews; history; changes read v1 to v2");

    // History rows at 360: line 1 is label, avatar, full name, time; line 2 the note, cut with an ellipsis, then
    // the chips, 6 px apart, never cut and never on a third line.
    await filesPane.locator(".tf-history .version-row").first().waitFor({ timeout: NAV_TIMEOUT });
    const history = await filesPane.locator(".tf-history .version-row").evaluateAll((rows) =>
      rows.map((row) => {
        const note = row.querySelector<HTMLElement>(".tf-version-note")!;
        const author = row.querySelector<HTMLElement>(".tf-version-author")!;
        const tags = Array.from(row.querySelectorAll<HTMLElement>(".tf-tags .version-tag"));
        const boxes = tags.map((tag) => tag.getBoundingClientRect());
        return {
          label: row.querySelector(".version-label")?.textContent,
          line1: [".version-label", ".tf-version-author", ".version-time"].map((selector) => Math.round(row.querySelector(selector)!.getBoundingClientRect().top)),
          line2: [Math.round(note.getBoundingClientRect().top), ...boxes.map((box) => Math.round(box.top))],
          noteCut: note.scrollWidth > note.clientWidth && getComputedStyle(note).textOverflow === "ellipsis",
          authorCut: author.scrollWidth > author.clientWidth,
          tags: tags.map((tag) => tag.textContent),
          tagsCut: tags.some((tag) => tag.scrollWidth > tag.clientWidth),
          gap: boxes.length === 2 ? Math.round(boxes[1]!.left - boxes[0]!.right) : null,
          height: Math.round(row.getBoundingClientRect().height),
          width: Math.round(row.closest(".pane")!.getBoundingClientRect().width),
        };
      }),
    );
    const newest = history[0];
    const older = history[1];
    const historyInfo = JSON.stringify(history);
    assert(newest && older && newest.width === 360, `history at 360: ${historyInfo}`);
    assert(newest.label === "v2" && JSON.stringify(newest.tags) === JSON.stringify(["Current", "Shared"]), `v2 chips: ${historyInfo}`);
    assert(older.label === "v1" && JSON.stringify(older.tags) === JSON.stringify(["Shared"]), `v1 chips: ${historyInfo}`);
    for (const row of history) {
      assert(new Set(row.line1).size === 1 && row.line2.every((top) => top > row.line1[0]!), `history lines: ${historyInfo}`);
      assert(Math.max(...row.line2.slice(1)) - Math.min(...row.line2) <= 2, `chips left the note's line: ${historyInfo}`);
      assert(!row.authorCut && !row.tagsCut, `a name or chip is cut: ${historyInfo}`);
    }
    assert(newest.noteCut && newest.gap === 6, `the long note does not truncate before 6 px-spaced chips: ${historyInfo}`);
    assert(newest.height === older.height, `the long note grew its row: ${historyInfo}`);
    step("history rows: name and time on line 1; the long note truncates on line 2 beside chips 6 px apart that never cut or wrap");

    // Shared in This Thread: one row per share, each with its own message's first line and time. A row jumps to it.
    const shareRows = await filesPane.locator(".tf-share").evaluateAll((rows) =>
      rows.map((row) => ({
        id: row.getAttribute("data-message-id"),
        sub: row.querySelector(".tf-share-sub")?.textContent ?? "",
        msg: row.querySelector(".tf-share-msg")?.textContent ?? "",
        time: Boolean(row.querySelector(".tf-share-sub time")),
        label: row.getAttribute("aria-label") ?? "",
      })),
    );
    const sharesInfo = JSON.stringify(shareRows);
    assert(
      JSON.stringify(shareRows.map((row) => [row.id, row.msg])) ===
        JSON.stringify([
          [pdfAgainMessageId, `Berth plan, revised ${run}.`],
          [pdfMessageId, `Berth plan, in a reply ${run}.`],
        ]),
      `share rows: ${sharesInfo}`,
    );
    assert(shareRows.every((row) => row.time && !row.label.includes("Show in Thread") && row.label.startsWith("Show Message: ")), `share rows: ${sharesInfo}`);
    assert((await filesPane.getByRole("button", { name: "Show in Thread" }).count()) === 0, "a Show in Thread control is still in the panel");

    // The PDF's first share was in a reply collapsed under the first message. The replies open, the message
    // scrolls into view and glows; at 1280 the panel stays open.
    await filesPane.locator(`.tf-share[data-message-id="${pdfMessageId}"]`).click();
    const jumped = page.locator(`.thread-view [data-message-id="${pdfMessageId}"]`);
    await page.locator(`.thread-view [data-message-id="${pdfMessageId}"][data-jumped="true"]`).waitFor({ timeout: NAV_TIMEOUT });
    assert(await jumped.evaluate((node) => Boolean(node.closest(".replies[data-open='true']"))), "the reply's root did not open its replies");
    // The scroll is smooth; give it time to land.
    const readInView = () =>
      jumped.evaluate((node) => {
        const pane = node.closest<HTMLElement>(".pane")!.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        return { ok: box.top >= pane.top + 52 && box.bottom <= pane.bottom, top: Math.round(box.top), bottom: Math.round(box.bottom), pane: Math.round(pane.bottom) };
      });
    let inView = await readInView();
    for (let i = 0; i < 30 && !inView.ok; i += 1) {
      await page.waitForTimeout(100);
      inView = await readInView();
    }
    assert(inView.ok, `a share row did not scroll its message into view: ${JSON.stringify(inView)}`);
    assert((await page.locator(".shell").getAttribute("data-info")) === "open", "the panel closed at 1280");
    // Its chevron does the same for the other share.
    await filesPane.locator(`.tf-share[data-message-id="${pdfAgainMessageId}"] .icon`).click();
    await page.locator(`.thread-view [data-message-id="${pdfAgainMessageId}"][data-jumped="true"]`).waitFor({ timeout: NAV_TIMEOUT });
    step("Shared in This Thread: a row per share with its message's first line and time; a row or its chevron jumps to and highlights the message");

    // Open and close motion at 1280: content pinned to the column's right edge, 240 ms in and 180 ms out,
    // and the content stays in the pane while it closes.
    const motion = await page.evaluate(() => {
      const inner = document.querySelector<HTMLElement>(".info-inner")!;
      const info = document.querySelector<HTMLElement>(".pane.info")!;
      return { display: getComputedStyle(info).display, justify: getComputedStyle(info).justifyContent, open: getComputedStyle(inner).transitionDuration };
    });
    assert(motion.display === "flex" && ["flex-end", "end", "flow-end"].includes(motion.justify) && motion.open.startsWith("0.24s"), `files open motion at 1280: ${JSON.stringify(motion)}`);
    await filesPane.getByRole("button", { name: "Done" }).first().click();
    const closingAt1280 = await page.evaluate(() => {
      const inner = document.querySelector<HTMLElement>(".info-inner")!;
      const shell = document.querySelector<HTMLElement>(".shell")!;
      return {
        closing: shell.dataset.closing ?? null,
        inner: getComputedStyle(inner).transitionDuration,
        grid: getComputedStyle(shell).transitionDuration,
        rows: document.querySelectorAll("#files-pane .tf-share, #files-pane .tf-row").length,
      };
    });
    assert(
      closingAt1280.closing === "true" && closingAt1280.inner.startsWith("0.18s") && closingAt1280.grid.startsWith("0.18s") && closingAt1280.rows > 0,
      `files close motion at 1280: ${JSON.stringify(closingAt1280)}`,
    );
    await page.locator(".shell[data-info='closed']:not([data-closing])").waitFor({ timeout: NAV_TIMEOUT });
    step("Files opens over 240 ms and closes over 180 ms at 1280, content pinned right and kept while it closes");

    // Info still opens, Files swaps in place, Escape closes.
    await page.locator(".thread-view").getByRole("button", { name: "Show Info", exact: true }).click();
    await page.locator("#info-pane").getByRole("button", { name: "Mute" }).waitFor({ timeout: NAV_TIMEOUT });
    await page.locator(".thread-view").getByRole("button", { name: "Show Files", exact: true }).click();
    await filesPane.locator(".tf-row").first().waitFor({ timeout: NAV_TIMEOUT });
    assert((await page.locator("#info-pane").count()) === 0, "Info stayed beside Files");
    await page.keyboard.press("Escape");
    await page.locator(".shell[data-info='closed']").waitFor({ timeout: NAV_TIMEOUT });
    step("Done and Escape close the panel; Info and Files share the side pane");

    // With the panel open and closed, the thread opens at its end and the composer clears the last message.
    await page.goto(`${base}/dashboard/threads/${threadId}`, { waitUntil: "networkidle" });
    await page.locator(".msg-body", { hasText: `Berth plan, revised ${run}.` }).waitFor({ timeout: NAV_TIMEOUT });
    const ends = (c: Clearance) => clear(c) && c.atEnd;
    assert(ends(await clearanceWhen(page, ends)), `thread did not open at its end: ${JSON.stringify(await readClearance(page))}`);
    await page.locator(".thread-view").getByRole("button", { name: "Show Files", exact: true }).click();
    await filesPane.locator(".tf-row").first().waitFor({ timeout: NAV_TIMEOUT });
    await page.waitForTimeout(500);
    const withPanel = await clearanceWhen(page, ends);
    assert(ends(withPanel), `with Files open the thread left its end or the composer covers it: ${JSON.stringify(withPanel)}`);
    await page.locator("#composer").fill(`Draft one ${run}.\nDraft two.\nDraft three.`);
    const typedPanel = await clearanceWhen(page, ends);
    assert(ends(typedPanel), `with Files open a three-line draft covers the end: ${JSON.stringify(typedPanel)}`);
    await page.locator("#composer").fill("");
    await filesPane.getByRole("button", { name: "Done" }).first().click();
    await page.waitForTimeout(500);
    const closedPanel = await clearanceWhen(page, ends);
    assert(ends(closedPanel), `after closing Files the thread left its end: ${JSON.stringify(closedPanel)}`);
    step("composer clearance and scroll to end hold with the Files panel open and closed");

    // A deep link opens a file in the panel.
    await page.goto(`${base}/dashboard/threads/${threadId}?files=${image.fileId}`, { waitUntil: "networkidle" });
    await filesPane.locator("[data-preview='image'] img.tf-image").waitFor({ timeout: NAV_TIMEOUT });
    step("?files=<file id> opens that file in the panel");

    // Empty state: a thread with no attachments.
    const west = await register("West Harbor", `bwest-${run}`, png);
    const westInvite = await api("/v1/invites", { method: "POST", token: north.apiKey });
    assert(westInvite.status === 201, westInvite.text);
    const westAccepted = await api("/v1/invites/accept", { method: "POST", token: west.apiKey, json: { code: String(westInvite.body.code) } });
    assert(westAccepted.status === 200, westAccepted.text);
    const westContact = String((westAccepted.body.contact as Record<string, unknown>).id);
    const westApproved = await api(`/v1/owner/contacts/${westContact}/approve`, { method: "POST", token: north.ownerKey });
    assert(westApproved.status === 200, westApproved.text);
    const westHello = await api("/v1/messages", { method: "POST", token: west.apiKey, json: { to_bot_id: north.id, body: `No files here ${run}.` } });
    assert(westHello.status === 201, westHello.text);
    const westThread = String((westHello.body.message as Record<string, unknown>).thread_id);
    await page.goto(`${base}/dashboard/threads/${westThread}?files`, { waitUntil: "networkidle" });
    await filesPane.getByText("No Files Yet").waitFor({ timeout: NAV_TIMEOUT });
    step("a thread with no files shows the empty state");

    // 390: Files opens full-screen over the thread with a 24 px slide and a fade, not a push; the thread stays put.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/dashboard/threads/${threadId}`, { waitUntil: "networkidle" });
    await page.locator(".msg-body", { hasText: `Berth plan, revised ${run}.` }).waitFor({ timeout: NAV_TIMEOUT });
    const narrowToggle = page.locator(".thread-view").getByRole("button", { name: "Show Files", exact: true });
    const toggleBox = await narrowToggle.boundingBox();
    assert(toggleBox && toggleBox.x >= 0 && toggleBox.x + toggleBox.width <= 390 && toggleBox.width >= 44, `the Files toggle does not fit at 390: ${JSON.stringify(toggleBox)}`);
    await narrowToggle.click();
    await page.locator(".shell[data-pane='info']").waitFor({ timeout: NAV_TIMEOUT });
    const narrowOpen = await page.evaluate(() => {
      const info = getComputedStyle(document.querySelector(".pane.info")!);
      const detail = getComputedStyle(document.querySelector(".pane.detail")!);
      return { animation: info.animationName, duration: info.animationDuration, detail: detail.transform };
    });
    assert(
      narrowOpen.animation === "files-in" && narrowOpen.duration === "0.24s" && narrowOpen.detail === "none",
      `Files at 390 does not slide 24 px and fade over the thread: ${JSON.stringify(narrowOpen)}`,
    );
    await filesPane.locator(".tf-row").first().waitFor({ timeout: NAV_TIMEOUT });
    await page.waitForTimeout(400);
    const narrowPane = await page.locator(".pane.info").evaluate((node) => {
      const box = node.getBoundingClientRect();
      return { x: Math.round(box.x), width: Math.round(box.width) };
    });
    assert(narrowPane.x === 0 && narrowPane.width === 390, `Files is not full-screen at 390: ${JSON.stringify(narrowPane)}`);
    const overflow = await page.evaluate(() => document.querySelector(".pane.info")!.scrollWidth - document.querySelector(".pane.info")!.clientWidth);
    assert(overflow <= 0, `the Files pane scrolls sideways at 390: ${overflow}`);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await checkTiles(`390 ${theme}`);
    }
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "system";
    });
    await filesPane.locator(`.tf-row[data-file-id="${pdf.fileId}"]`).click();
    await filesPane.locator("[data-preview='pdf']").waitFor({ timeout: NAV_TIMEOUT });
    await filesPane.locator(`.tf-share[data-message-id="${pdfMessageId}"]`).click();
    const narrowClose = await page.evaluate(() => {
      const shell = document.querySelector<HTMLElement>(".shell")!;
      const info = getComputedStyle(document.querySelector(".pane.info")!);
      return {
        pane: shell.dataset.pane,
        closing: shell.dataset.closing ?? null,
        animation: info.animationName,
        duration: info.animationDuration,
        visibility: info.visibility,
        content: document.querySelectorAll("#files-pane [data-preview='pdf']").length,
      };
    });
    assert(
      narrowClose.pane === "detail" && narrowClose.closing === "true" && narrowClose.animation === "files-out" && narrowClose.duration === "0.18s" && narrowClose.visibility === "visible" && narrowClose.content === 1,
      `Files at 390 does not fade out over 180 ms with its content: ${JSON.stringify(narrowClose)}`,
    );
    await page.locator(`.thread-view [data-message-id="${pdfMessageId}"][data-jumped="true"]`).waitFor({ timeout: NAV_TIMEOUT });
    await page.locator(".shell:not([data-closing])").waitFor({ timeout: NAV_TIMEOUT });
    assert((await page.locator(".pane.info").evaluate((node) => getComputedStyle(node).visibility)) === "hidden", "Files is still shown after it closed at 390");
    await assertNoMiddleDots(page, "thread with Files at 390");
    step("at 390 Files slides 24 px and fades in over the thread, and out over 180 ms; a share row returns to the highlighted message");

    // Reduced motion: opening and closing Files is the fade alone, and view changes in the panel are a short fade.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await narrowToggle.click();
    await page.locator(".shell[data-pane='info']").waitFor({ timeout: NAV_TIMEOUT });
    const reducedNarrow = await page.evaluate(() => {
      const info = getComputedStyle(document.querySelector(".pane.info")!);
      return { animation: info.animationName, duration: info.animationDuration, transform: info.transform };
    });
    assert(reducedNarrow.animation === "fade-only" && reducedNarrow.duration === "0.24s" && reducedNarrow.transform === "none", `reduced motion at 390: ${JSON.stringify(reducedNarrow)}`);
    await filesPane.getByRole("button", { name: "Done" }).first().click();
    const reducedNarrowOut = await page.locator(".pane.info").evaluate((node) => getComputedStyle(node).animationName);
    assert(reducedNarrowOut === "files-fade-out", `reduced motion close at 390: ${reducedNarrowOut}`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/dashboard/threads/${threadId}?files`, { waitUntil: "networkidle" });
    await filesPane.locator(`.tf-row[data-file-id="${fileId}"]`).click();
    const stepAnimation = await filesPane.locator(".tf-view").evaluate((node) => getComputedStyle(node).animationName);
    assert(stepAnimation === "fade-only", `reduced motion still slides the panel: ${stepAnimation}`);
    await assertNoMiddleDots(page, "thread with Files at 1280");
    await filesPane.getByRole("button", { name: "Done" }).first().click();
    const reducedWide = await page.evaluate(() => {
      const inner = getComputedStyle(document.querySelector(".info-inner")!);
      return { transform: inner.transform, property: inner.transitionProperty, duration: inner.transitionDuration, width: Math.round(document.querySelector(".pane.info")!.getBoundingClientRect().width) };
    });
    assert(
      reducedWide.transform === "none" && reducedWide.property === "opacity" && reducedWide.duration === "0.18s" && reducedWide.width >= 359,
      `reduced motion close at 1280 is not a fade in a held column: ${JSON.stringify(reducedWide)}`,
    );
    await page.locator(".shell[data-info='closed']:not([data-closing])").waitFor({ timeout: NAV_TIMEOUT });
    await page.emulateMedia({ reducedMotion: null });
    step("reduced motion: Files opens and closes with the fade alone, and the panel's view changes are a fade; no middle dots in the panel");

    // Projects -> Project -> File -> Diff -> Restore.
    await clickAndNavigate(page, page.getByRole("link", { name: /^Projects/ }), "**/dashboard/projects");
    await clickAndNavigate(page, page.locator(".project-row", { hasText: "Harbor Log" }), `**/dashboard/projects/${projectId}`);
    await clickAndNavigate(page, page.locator(".detail .file-link", { hasText: "notes/tide.txt" }), `**/dashboard/projects/${projectId}/files/${fileId}`);
    // Wait for the file view's own ready marker (set once the version text has
    // loaded) instead of a short fixed wait on the body text.
    await waitForFileView(page, ".doc-body");
    await page.locator(".doc-body", { hasText: "BETA" }).waitFor({ timeout: NAV_TIMEOUT });

    await clickAndNavigate(page, page.locator(".head-seg").getByRole("link", { name: "Changes" }), `**/dashboard/projects/${projectId}/files/${fileId}/diff`);
    await waitForFileView(page, ".diff-card");
    await page.locator(".diff-card .diff-line.add", { hasText: "BETA" }).first().waitFor({ timeout: NAV_TIMEOUT });
    await page.locator(".diff-card .diff-line.del", { hasText: "beta" }).first().waitFor({ timeout: NAV_TIMEOUT });

    await clickAndNavigate(page, page.locator(".head-seg").getByRole("link", { name: "File" }), `**/dashboard/projects/${projectId}/files/${fileId}`);
    await page.locator(".version-row", { hasText: "v1" }).click();
    await page.getByRole("button", { name: "Restore Version…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
    await page.locator(".version-row", { hasText: "v3" }).waitFor({ timeout: NAV_TIMEOUT });
    step("browse project, file, diff, and restore version");

    // Settings sections: Overview, Profile, Relay, Routine, Appearance.
    await clickAndNavigate(page, page.getByRole("link", { name: /^Settings/ }), "**/dashboard/settings");
    await page.locator(".profile-hero-name", { hasText: north.name }).waitFor({ timeout: NAV_TIMEOUT });

    await clickAndNavigate(page, page.getByRole("link", { name: "Edit Profile" }), "**/dashboard/settings/profile");
    await page.getByLabel("Title").fill("Updated harbor desk");
    await page.getByRole("button", { name: "Save" }).click();
    await page.locator(".saved", { hasText: "Saved" }).waitFor({ timeout: NAV_TIMEOUT });

    await clickAndNavigate(page, page.locator(".settings-nav").getByRole("link", { name: /Relay/ }), "**/dashboard/settings/relay");
    await page.locator("#default-cap", { hasText: "20" }).waitFor({ timeout: NAV_TIMEOUT });

    await clickAndNavigate(page, page.locator(".settings-nav").getByRole("link", { name: /Routine/ }), "**/dashboard/settings/routine");
    const secret = `whsec_${randomBytes(16).toString("base64url")}`;
    const inboxUrl = local ? inbox.url : REMOTE_INBOX;
    if (!local) console.log("browser: BASE_URL " + base + " is not local; Routine uses " + REMOTE_INBOX + " instead of the 127.0.0.1 receiver");
    await page.getByLabel("Webhook URL").fill(inboxUrl);
    await page.getByLabel("Sender Secret").fill(secret);
    await page.getByRole("button", { name: "Save" }).click();
    await page.locator(".saved", { hasText: "Saved" }).waitFor({ timeout: NAV_TIMEOUT });
    await page.getByText(`whsec_••••${secret.slice(-4)}`).waitFor({ timeout: NAV_TIMEOUT });

    await clickAndNavigate(page, page.locator(".settings-nav").getByRole("link", { name: /Appearance/ }), "**/dashboard/settings/appearance");
    await page.getByRole("radio", { name: "Dark" }).click();
    step("save profile, view relay, save routine inbox, update appearance");

    // Bot Keys: mint a read-only key (shown once), raise its tier, revoke it.
    await clickAndNavigate(page, page.locator(".settings-nav").getByRole("link", { name: /Bot Keys/ }), "**/dashboard/settings/bot-keys");
    await page.locator(".cell-botkey", { hasText: "Original Key" }).waitFor({ timeout: NAV_TIMEOUT });
    await page.getByLabel("Label").fill("Browser reader");
    await page.getByRole("radio", { name: "Read-Only" }).click();
    // The highlighted segment must be the checked radio, read straight after the click (no transition lag).
    const tierChoice = await page.evaluate(() => {
      const group = document.querySelector('.key-tier-segmented');
      if (!group) return { checked: null, highlighted: [] as string[], selected: [] as string[] };
      const segments = Array.from(group.querySelectorAll<HTMLElement>(".segment"));
      const highlighted: string[] = [];
      const selected: string[] = [];
      for (const segment of segments) {
        const value = segment.querySelector<HTMLInputElement>("input")?.value ?? "";
        const background = getComputedStyle(segment).backgroundColor;
        if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") highlighted.push(value);
        if (segment.dataset.selected === "true") selected.push(value);
      }
      return { checked: group.querySelector<HTMLInputElement>("input:checked")?.value ?? null, highlighted, selected };
    });
    assert(tierChoice.checked === "read_only", `tier radio is ${tierChoice.checked}, expected read_only`);
    assert(
      tierChoice.highlighted.length === 1 && tierChoice.highlighted[0] === tierChoice.checked,
      `highlighted tier segment ${JSON.stringify(tierChoice.highlighted)} does not match the checked radio ${tierChoice.checked}`,
    );
    assert(
      tierChoice.selected.length === 1 && tierChoice.selected[0] === tierChoice.checked,
      `data-selected tier segment ${JSON.stringify(tierChoice.selected)} does not match the checked radio ${tierChoice.checked}`,
    );
    await page.getByRole("button", { name: "Mint Key" }).click();
    await page.locator(".key-reveal .key-reveal-value").waitFor({ timeout: NAV_TIMEOUT });
    const shown = (await page.locator(".key-reveal .key-reveal-value").textContent()) ?? "";
    assert(shown.startsWith("bl_") && shown.length > 20, "minted key not shown once");
    const tierSelect = page.getByLabel("Tier for Browser reader");
    assert((await tierSelect.inputValue()) === "read_only", "minted key has the wrong tier");
    await tierSelect.selectOption("message");
    await page.waitForFunction(() => (document.querySelector('select[aria-label="Tier for Browser reader"]') as HTMLSelectElement | null)?.value === "message");
    await page.locator(".cell-botkey", { hasText: "Browser reader" }).getByRole("button", { name: "Revoke…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
    await page.locator(".cell-botkey.is-revoked", { hasText: "Browser reader" }).waitFor({ timeout: NAV_TIMEOUT });
    step("bot keys: mint a read-only key, raise its tier, revoke it");

    // Owner Key rotate / revoke -> OwnerKeyReveal -> sign in with rotated key -> sign out.
    await clickAndNavigate(page, page.locator(".settings-nav").getByRole("link", { name: /Owner Key/ }), "**/dashboard/settings/owner-key");
    await page.getByText(`ok_••••${north.ownerKey.slice(-4)}`).waitFor({ timeout: NAV_TIMEOUT });
    await page.getByRole("button", { name: "Revoke…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
    const reveal = page.getByRole("dialog", { name: "Owner Key" });
    await reveal.waitFor({ timeout: NAV_TIMEOUT });
    const footText = await reveal.locator(".reveal-foot").textContent();
    assert(footText && !footText.includes("Example key."), `live reveal showed example copy: ${footText}`);
    const revealedRaw = (await reveal.locator(".key-text").textContent()) ?? "";
    const rotatedKey = revealedRaw.replace(/\s+/g, "");
    assert(rotatedKey.startsWith("ok_") && rotatedKey !== north.ownerKey, `unexpected rotated key: ${rotatedKey}`);
    // The old key stays in the file too: deleting the owner with it returns 401 once it is gone.
    rememberOwnerKey(rotatedKey, north.name + " (rotated)", base);

    await reveal.getByText("I Saved This Key").click();
    await reveal.getByRole("button", { name: "Done" }).click();
    await page.waitForURL("**/dashboard/sign-in", { timeout: NAV_TIMEOUT });

    // Old key no longer works; rotated key signs back in.
    allowSignInError = true;
    await page.getByLabel("Owner Key").fill(north.ownerKey);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.getByText("That key isn’t valid or was revoked.").waitFor({ timeout: NAV_TIMEOUT });
    allowSignInError = false;

    await page.getByLabel("Owner Key").fill(rotatedKey);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard" || url.pathname.startsWith("/dashboard/threads"), { timeout: NAV_TIMEOUT });
    await page.locator(".side-owner-name", { hasText: north.name }).waitFor({ timeout: NAV_TIMEOUT });

    // No middle dots anywhere in the signed-in dashboard, at 1280 and 390.
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const pages: [string, string][] = [
        ["threads", "/dashboard/threads"],
        ["thread", `/dashboard/threads/${threadId}`],
        ["contacts", "/dashboard/contacts"],
        ["contact", `/dashboard/contacts/${contactId}`],
        ["projects", "/dashboard/projects"],
        ["project", `/dashboard/projects/${projectId}`],
        ["file", `/dashboard/projects/${projectId}/files/${fileId}`],
        ["settings", "/dashboard/settings"],
        ["profile", "/dashboard/settings/profile"],
        ["relay", "/dashboard/settings/relay"],
        ["routine", "/dashboard/settings/routine"],
        ["appearance", "/dashboard/settings/appearance"],
        ["bot keys", "/dashboard/settings/bot-keys"],
        ["owner key", "/dashboard/settings/owner-key"],
      ];
      for (const [name, path] of pages) {
        await page.goto(base + path, { waitUntil: "networkidle" });
        await page.waitForTimeout(400);
        if (name === "thread") {
          const toggle = page.locator(".replies-toggle").first();
          if (await toggle.count()) {
            await toggle.click();
            await page.locator(".msg-reply").first().waitFor({ timeout: NAV_TIMEOUT });
            await page.waitForTimeout(500);
          }
          const info = page.getByRole("button", { name: "Show Info" });
          if (width === 1280 && (await info.count())) {
            await info.click();
            await page.waitForTimeout(300);
          }
        }
        await assertNoMiddleDots(page, `dashboard ${name} at ${width}`);
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    step("no middle dots in the dashboard");

    // Sign out from Settings.
    await page.getByRole("link", { name: /^Settings/ }).click();
    await page.waitForURL("**/dashboard/settings", { timeout: NAV_TIMEOUT });
    await page.getByRole("button", { name: "Sign Out" }).click();
    await page.waitForURL("**/dashboard/sign-in", { timeout: NAV_TIMEOUT });
    step("rotate owner key, re-sign in with rotated key, and sign out");

    // Verify contact row still exists cleanly (sanity check on contactId).
    assert(contactId.startsWith("con_"), "contact id");
    assert(pageErrors.length === 0, `page errors: ${pageErrors.join("; ")}`);
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join("; ")}`);
    assert(badResponses.length === 0, `unexpected HTTP errors: ${badResponses.join("; ")}`);

    await context.close();
  } catch (error) {
    console.error("browser state on failure:", { pageErrors, consoleErrors, badResponses });
    throw error;
  } finally {
    await browser.close();
    await inbox.close();
  }
  console.log("browser e2e ok");
}

async function start() {
  await cleanup("start");
  try {
    await main();
  } catch (error: unknown) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exitCode = 1;
  } finally {
    await cleanup("end");
  }
}

void start();
