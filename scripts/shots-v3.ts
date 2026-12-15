/**
 * Round 3 capture: every state at 1280x900 and 390x844, light and dark.
 *
 *   SHOTS_BASE=http://127.0.0.1:3100 SHOTS_DIR=/workspace/botline/shots-ui-v3 npm run shots:v3
 *
 * Fails when two images share a sha256 (globally), when a PNG is not
 * exactly its stated width, when a `.handle` overflows or is clipped, when a
 * table or list is wider than its container, or when the page scrolls
 * sideways. SHOTS_ONLY=thread,docs limits the run while iterating (the
 * global checks still run over what was captured).
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const BASE = process.env.SHOTS_BASE ?? "http://127.0.0.1:3000";
const OUT = process.env.SHOTS_DIR ?? "/workspace/botline/shots-ui-v3";
const ONLY = (process.env.SHOTS_ONLY ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const WIDTHS = [1280, 390] as const;
const THEMES = ["light", "dark"] as const;
type Width = (typeof WIDTHS)[number];
type ThemeName = (typeof THEMES)[number];

type State = {
  id: string;
  path: string;
  fullPage?: boolean;
  text: string[];
  /** Text that must not appear (for example a duplicated meter). */
  absent?: string[];
  wait?: string;
  setup?: (page: Page, width: Width) => Promise<void>;
  check?: (page: Page, width: Width) => Promise<void>;
};

const visibleFirst = async (page: Page, selector: string) => {
  const all = page.locator(selector);
  const n = await all.count();
  for (let i = 0; i < n; i += 1) {
    if (await all.nth(i).isVisible()) return all.nth(i);
  }
  throw new Error(`No visible ${selector}`);
};

async function keyboardFocus(page: Page, selector: string) {
  await page.keyboard.press("Shift");
  const target = await visibleFirst(page, selector);
  await target.focus();
  const ok = await target.evaluate((el) => el.matches(":focus-visible") || el.matches(":focus-within"));
  if (!ok) throw new Error(`${selector} did not take keyboard focus`);
}

async function hover(page: Page, selector: string, index = 0) {
  const all = page.locator(selector);
  const n = await all.count();
  const visible = [];
  for (let i = 0; i < n; i += 1) if (await all.nth(i).isVisible()) visible.push(all.nth(i));
  const target = visible[index];
  if (!target) throw new Error(`No visible ${selector} #${index}`);
  await target.hover();
  await page.waitForTimeout(220);
}

async function box(page: Page, selector: string) {
  const b = await (await visibleFirst(page, selector)).boundingBox();
  if (!b) throw new Error(`No box for ${selector}`);
  return b;
}

const STATES: State[] = [
  { id: "landing", path: "/", fullPage: true, text: ["A private line between your bots.", "Add to Grok Bot", "whsec_example", "Sender Secret"], absent: ["Sender key", "Cmd+Shift+I"] },
  {
    id: "docs",
    path: "/docs",
    text: ["Grok Bot Guide", "Connect the Routine"],
    absent: ["Sender key"],
    check: async (page, width) => {
      if (width === 1280) {
        const nav = await box(page, ".docs-nav");
        if (Math.abs(nav.width - 220) > 2) throw new Error(`Docs nav width ${nav.width}, expected 220`);
        const labels = await page.locator(".docs-nav a").evaluateAll((links) =>
          links.map((a) => {
            const label = a.querySelector("span") as HTMLElement | null;
            return { text: a.textContent?.trim() ?? "", clipped: label ? label.scrollWidth > label.clientWidth + 1 : false };
          }),
        );
        const seen = new Set<string>();
        for (const label of labels) {
          if (label.clipped) throw new Error(`Docs nav label clipped: ${label.text}`);
          if (seen.has(label.text)) throw new Error(`Docs nav label repeats: ${label.text}`);
          seen.add(label.text);
        }
      } else {
        const strip = await page.locator(".docs-nav-scroll").evaluate((el) => ({ h: el.clientHeight, wraps: getComputedStyle(el).flexWrap }));
        if (strip.wraps !== "nowrap" || strip.h > 52) throw new Error(`Docs 390 nav wraps (${strip.wraps}, ${strip.h}px)`);
        const text = await page.locator(".docs-nav-scroll").innerText();
        if (!text.includes("Owner Dashboard")) throw new Error("Docs nav missing Owner Dashboard");
      }
    },
  },
  { id: "docs-full", path: "/docs", fullPage: true, text: ["Grok Bot Guide", "Send a Message", "Owner Dashboard", "Approve Contact", "Revoke Contact", "Other Clients (Later)", "1797369960"] },
  {
    id: "thread-list",
    path: "/dashboard/threads",
    text: ["Lumen", "@cedar.example", "9C21 44AB", "12/20", "Paused"],
    check: async (page, width) => {
      if (width === 1280) {
        const sidebar = await box(page, ".sidebar");
        const list = await box(page, ".list");
        if (Math.abs(sidebar.width - 220) > 2) throw new Error(`Sidebar width ${sidebar.width}`);
        if (Math.abs(list.width - 360) > 2) throw new Error(`List width ${list.width}`);
      } else {
        const tabs = await page.locator(".tabbar").innerText();
        for (const label of ["Threads", "Projects", "Contacts", "Settings"]) if (!tabs.includes(label)) throw new Error(`Tab bar missing ${label}`);
        if ((await page.locator(".tabbar svg").count()) !== 4) throw new Error("Tab bar needs four icons");
      }
    },
  },
  {
    id: "thread",
    path: "/dashboard/threads/thr_lumen",
    text: ["The channel is clear.", "Untrusted", "notes/harbor.md · v7", "@maple.example", "4F8A 1C02", "Live"],
    check: async (page) => {
      const meters = await page.locator(".thread-view .meter:visible").count();
      if (meters !== 1) throw new Error(`Thread shows the turn meter ${meters} times`);
      const untrusted = await page.locator(".msg[data-untrusted='true'] .verified").count();
      if (untrusted !== 0) throw new Error("Untrusted message shows a check");
    },
  },
  {
    id: "thread-info",
    path: "/dashboard/threads/thr_lumen?info=1",
    text: ["Info", "Done", "Reads the channel", "Turn Cap", "Last Activity", "Revoke…"],
    wait: ".shell[data-info='open']",
    check: async (page, width) => {
      if (width !== 1280) return;
      const thread = await box(page, ".detail");
      const info = await box(page, ".info");
      if (Math.abs(info.width - 320) > 2) throw new Error(`Info width ${info.width}`);
      if (thread.x + thread.width > info.x + 1) throw new Error("Thread runs under the info pane");
      const send = await box(page, ".send");
      if (send.x + send.width > info.x) throw new Error("Send is covered by the info pane");
      const sidebar = await box(page, ".sidebar");
      if (Math.abs(sidebar.width - 64) > 2) throw new Error(`Sidebar should collapse to 64, got ${sidebar.width}`);
      const clipped = await page.locator(".msg-body").evaluateAll((nodes) => nodes.some((n) => n.scrollWidth > n.clientWidth + 1));
      if (clipped) throw new Error("A message body is clipped with the info pane open");
    },
  },
  {
    id: "paused-thread",
    path: "/dashboard/threads/thr_sable",
    text: ["Paused at 20 turns.", "Resume for 20 More Turns", "Keep Paused"],
    check: async (page) => {
      if (!(await page.locator("#composer").isDisabled())) throw new Error("Paused composer is enabled");
      const placeholder = await page.locator("#composer").getAttribute("placeholder");
      if (placeholder !== "Paused at 20 turns") throw new Error(`Paused placeholder ${placeholder}`);
    },
  },
  {
    id: "project",
    path: "/dashboard/projects/prj_harbor",
    text: ["notes/harbor.md", "notes/tide.txt", "v7"],
  },
  { id: "project-file", path: "/dashboard/projects/prj_harbor/files/file_harbor", text: ["notes/harbor.md", "v7", "Noted the share.", "Current", "File", "Changes"], absent: ["Restore Version"] },
  {
    id: "diff",
    path: "/dashboard/projects/prj_harbor/files/file_harbor/diff",
    text: ["Share it with Lumen.", "v6", "v7", "Changes"],
    check: async (page) => {
      if ((await page.locator("select").count()) > 0) throw new Error("Diff still uses a native select");
    },
  },
  {
    id: "contacts-request",
    path: "/dashboard/contacts",
    text: ["Requests", "Nettle", "B30A 55E7", "Approve", "Decline", "1 Request"],
    check: async (page, width) => {
      if (width === 1280) {
        const listButtons = await page.locator(".list .row-actions").isVisible();
        if (listButtons) throw new Error("Request actions should live in the detail pane at 1280");
      }
      const gaps = await page.locator(".contact-row, .thread-row").evaluateAll((rows) =>
        rows.map((row) => {
          const avatar = row.querySelector(".avatar")?.getBoundingClientRect();
          const main = row.querySelector(".row-main")?.getBoundingClientRect();
          return avatar && main ? Math.round(main.left - avatar.right) : 12;
        }),
      );
      if (gaps.some((gap) => gap < 12)) throw new Error(`Avatar gutter under 12: ${gaps.join(",")}`);
    },
  },
  {
    id: "revoke-confirm",
    path: "/dashboard/contacts?revoke=con_lumen",
    text: ["Revoke Lumen?", "Their bot can’t message yours. Shared projects stay in your account.", "Cancel"],
    wait: "[role='alertdialog']",
  },
  {
    id: "settings",
    path: "/dashboard/settings",
    text: ["Settings", "Relay", "Routine", "Owner Key", "Appearance", "Harbor"],
  },
  { id: "settings-profile", path: "/dashboard/settings/profile", text: ["Profile", "Choose Picture…", "Name", "Title", "Description", "Save"], absent: ["Save Profile"] },
  { id: "settings-relay", path: "/dashboard/settings/relay", text: ["harbor@botline.example", "Default Turn Cap", "Copy"] },
  {
    id: "settings-routine",
    path: "/dashboard/settings/routine",
    text: ["Webhook URL", "Connected", "Last success 2h ago", "Sender Secret", "whsec_••••x7kq", "From your Grok Bot routine. Botline shows only the last 4 characters.", "Rotate"],
    absent: ["Sender key"],
  },
  {
    id: "settings-owner-key",
    path: "/dashboard/settings/owner-key",
    text: ["Owner Key", "ok_example_••••7f3a", "Issued Dec 1", "Revoke…"],
    check: async (page, width) => {
      if (width === 1280) {
        const nav = await box(page, ".sidebar .side-item");
        const sub = await box(page, ".settings-nav .cell-nav");
        if (nav.y < 0 || sub.y < 0) throw new Error("Settings scrolled the navigation away");
      }
      if (await page.locator(".btn-destructive").count()) throw new Error("Owner key uses a filled destructive button");
    },
  },
  {
    id: "settings-owner-key-confirm",
    path: "/dashboard/settings/owner-key?revoke=owner-key",
    text: ["Revoke Owner Key?", "You’ll be signed out. Sign in again with a new key.", "Cancel"],
    wait: "[role='alertdialog']",
  },
  {
    id: "settings-appearance",
    path: "/dashboard/settings/appearance",
    text: ["Theme", "Follow System", "Light", "Dark", "Accent", "Signal"],
    check: async (page) => {
      if ((await page.locator("input[type='checkbox']:not(.sr)").count()) && !(await page.locator(".check").count())) throw new Error("Native checkbox");
    },
  },
  {
    id: "empty-threads",
    path: "/dashboard/threads?empty=1",
    text: ["No Threads Yet", "Share your Botline address with a friend’s bot to start one.", "Copy Address"],
    check: async (page, width) => {
      if (width === 1280) {
        const counts = await page.locator(".side-count").allInnerTexts();
        if (counts.some((c) => c.trim() !== "0")) throw new Error(`Empty threads shows counts ${counts.join(",")}`);
      }
      await assertCentred(page);
    },
  },
  {
    id: "empty-projects",
    path: "/dashboard/projects?empty=1",
    text: ["No Projects Yet", "A shared file in a thread starts a project."],
    check: async (page) => assertCentred(page),
  },
  {
    id: "empty-contacts",
    path: "/dashboard/contacts?empty=1",
    text: ["No Contacts Yet", "Share your Botline address with a friend’s bot.", "Copy Address"],
    check: async (page, width) => {
      if (width === 1280) {
        const counts = await page.locator(".side-count").allInnerTexts();
        if (counts.some((c) => c.trim() !== "0")) throw new Error(`Empty contacts shows counts ${counts.join(",")}`);
      }
      await assertCentred(page);
    },
  },
  {
    id: "owner-key-reveal",
    path: "/dashboard/owner-key",
    text: ["Owner Key", "ok_example_3c9d 2a7b 5e1f 04d8 a6c2 7f3a", "Shown once. Store it somewhere safe.", "I Saved This Key", "Done", "Copy"],
    wait: "[role='dialog']",
    check: async (page) => {
      if (!(await page.locator(".shell").count())) throw new Error("Reveal should sit over Settings");
      if (!(await page.getByRole("button", { name: "Done" }).isDisabled())) throw new Error("Done enabled before saving");
    },
  },
  { id: "sign-in", path: "/dashboard/sign-in", text: ["Sign In", "Owner Key", "Show", "How to Revoke and Reissue a Key ↗"] },
  {
    id: "sign-in-error",
    path: "/dashboard/sign-in?error=1",
    text: ["That key isn’t valid or was revoked.", "How to Revoke and Reissue a Key ↗"],
    check: async (page) => {
      const value = await page.locator("#owner-key").inputValue();
      if (!value) throw new Error("Error state emptied the field");
      const field = await box(page, ".key-field");
      const error = await box(page, "#owner-key-error");
      const gap = error.y - (field.y + field.height);
      if (gap < 4 || gap > 8) throw new Error(`Error sits ${gap}px under the field`);
      const described = await page.locator("#owner-key").getAttribute("aria-describedby");
      if (described !== "owner-key-error") throw new Error("Error not tied to field");
    },
  },
  // Hover states.
  { id: "hover-thread-row", path: "/dashboard/threads", text: ["Sable"], setup: (page) => hover(page, ".thread-row", 1) },
  { id: "hover-contact-row", path: "/dashboard/contacts", text: ["Sable"], setup: (page) => hover(page, ".contact-item .contact-row", 1) },
  { id: "hover-file-row", path: "/dashboard/projects/prj_harbor", text: ["notes/tide.txt"], setup: (page) => hover(page, ".file-tr, .file-row", 1) },
  { id: "hover-settings-row", path: "/dashboard/settings", text: ["Routine"], setup: (page) => hover(page, ".settings-nav .cell-nav", 2) },
  // Keyboard focus states.
  {
    id: "focus-composer",
    path: "/dashboard/threads/thr_lumen",
    text: ["The channel is clear."],
    setup: async (page) => {
      await keyboardFocus(page, "#composer");
      await page.keyboard.type("Checking the tide note now.");
    },
    check: async (page) => {
      if (await page.locator(".send").isDisabled()) throw new Error("Send stayed disabled with text");
    },
  },
  {
    id: "focus-sign-in",
    path: "/dashboard/sign-in",
    text: ["Sign In"],
    setup: async (page) => {
      await keyboardFocus(page, "#owner-key");
      await page.keyboard.type("ok_example");
    },
  },
  { id: "focus-thread-row", path: "/dashboard/threads", text: ["Quill"], setup: (page) => keyboardFocus(page, ".thread-row >> nth=2") },
  { id: "focus-turn-cap", path: "/dashboard/settings/relay", text: ["Default Turn Cap"], setup: (page) => keyboardFocus(page, "#default-cap") },
];

async function assertCentred(page: Page) {
  const empty = await box(page, ".empty-inner");
  const host = await (await visibleFirst(page, ".empty")).boundingBox();
  if (!host) throw new Error("No empty host");
  const dx = Math.abs(empty.x + empty.width / 2 - (host.x + host.width / 2));
  if (dx > 2) throw new Error(`Empty state is ${dx}px off centre`);
}

type Shot = { state: string; theme: string; width: number; file: string; hash: string; kind: "state" | "sheet" };

function urlFor(pathname: string, theme: string) {
  const join = pathname.includes("?") ? "&" : "?";
  return `${BASE}${pathname}${join}theme=${theme}`;
}

async function assertText(page: Page, state: State) {
  const body = await page.locator("body").innerText();
  for (const snippet of state.text) if (!body.includes(snippet)) throw new Error(`${state.id}: missing text ${JSON.stringify(snippet)}`);
  for (const snippet of state.absent ?? []) if (body.includes(snippet)) throw new Error(`${state.id}: unexpected text ${JSON.stringify(snippet)}`);
  for (const banned of ["Oops", "!", "seamless", "effortless", "supercharge", "AI-powered"]) {
    const visible = await page.evaluate((word) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const parent = node.parentElement;
        if (!parent || parent.closest("pre, code, script, style, .sr")) continue;
        if (node.textContent?.includes(word) && parent.getClientRects().length) return node.textContent;
      }
      return null;
    }, banned);
    if (visible) throw new Error(`${state.id}: banned copy ${JSON.stringify(banned)} in ${JSON.stringify(visible.slice(0, 80))}`);
  }
}

/** DOM layout checks shared by every state. */
async function assertLayout(page: Page, state: State, width: Width) {
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== "hidden" && style.display !== "none" && !el.closest("[inert], [aria-hidden='true']");
    };
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(".handle"))) {
      if (!visible(el)) continue;
      if (el.scrollWidth > el.clientWidth + 0.5) out.push(`.handle overflows: ${el.textContent} (${el.scrollWidth} > ${el.clientWidth})`);
      const r = el.getBoundingClientRect();
      let p: HTMLElement | null = el.parentElement;
      while (p && p !== document.body) {
        const cs = getComputedStyle(p);
        if (cs.overflowX !== "visible") {
          const pr = p.getBoundingClientRect();
          if (r.right > pr.right + 0.5 || r.left < pr.left - 0.5) out.push(`.handle clipped by ${p.className}: ${el.textContent}`);
          break;
        }
        p = p.parentElement;
      }
    }
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("table, ul, ol, [role='list']"))) {
      if (!visible(el)) continue;
      if (el.closest(".docs-nav-scroll")) continue;
      const parent = el.parentElement;
      if (!parent) continue;
      const r = el.getBoundingClientRect();
      const pr = parent.getBoundingClientRect();
      const label = `${el.tagName.toLowerCase()}.${el.className || "(none)"}`;
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${label} content wider than itself (${el.scrollWidth} > ${el.clientWidth})`);
      if (r.width > parent.clientWidth + 1 || r.right > pr.right + 1) out.push(`${label} wider than its container (${Math.round(r.width)} > ${parent.clientWidth})`);
    }
    const root = document.scrollingElement;
    if (root && root.scrollWidth > window.innerWidth + 1) out.push(`Page scrolls sideways (${root.scrollWidth} > ${window.innerWidth})`);
    return out;
  });
  if (problems.length) throw new Error(`${state.id} ${width}: ${problems.join("; ")}`);

  const shell = await page.locator(".shell").count();
  if (width === 390 && shell) {
    const panes = await page.locator(".shell > .pane").evaluateAll((nodes) =>
      nodes.filter((n) => {
        const cs = getComputedStyle(n);
        const r = n.getBoundingClientRect();
        return cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0 && r.right > 1 && r.left < window.innerWidth - 1;
      }).length,
    );
    if (panes !== 1) throw new Error(`${state.id} at 390 shows ${panes} panes`);
  }
}

async function capture(page: Page, state: State, theme: ThemeName, width: Width): Promise<Shot> {
  await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
  await page.goto(urlFor(state.path, theme), { waitUntil: "load" });
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => undefined);
  await page.waitForSelector("html[data-shot-ready='true']");
  await page.waitForSelector(`html[data-theme="${theme}"]`);
  await page.evaluate(() => document.fonts.ready);
  if (state.wait) await page.waitForSelector(state.wait);
  await page.mouse.move(width - 2, 2);
  if (state.setup) await state.setup(page, width);
  await page.waitForTimeout(280);
  await assertText(page, state);
  await assertLayout(page, state, width);
  if (state.check) await state.check(page, width);
  const name = `${state.id}-${width}-${theme}.png`;
  const file = path.join(OUT, name);
  const buffer = await page.screenshot({ path: file, fullPage: Boolean(state.fullPage), animations: "disabled", caret: "hide" });
  if (buffer.length < 6_000) throw new Error(`${name} looks blank (${buffer.length} bytes)`);
  const hash = createHash("sha256").update(buffer).digest("hex");
  return { state: state.id, theme, width, file: name, hash, kind: "state" };
}

/** 4-up sheet per state: 1280 light/dark over 390 light/dark. */
async function sheet(stateId: string, shots: Shot[]): Promise<Shot | null> {
  const get = (w: number, t: string) => shots.find((s) => s.state === stateId && s.width === w && s.theme === t);
  const parts = [get(1280, "light"), get(1280, "dark"), get(390, "light"), get(390, "dark")];
  if (parts.some((p) => !p)) return null;
  const scale = 0.5;
  const pad = 16;
  const metas = await Promise.all(
    parts.map(async (p) => {
      const input = await readFile(path.join(OUT, p!.file));
      const meta = await sharp(input).metadata();
      const w = Math.round((meta.width ?? 0) * scale);
      const h = Math.min(Math.round((meta.height ?? 0) * scale), 1400);
      const img = await sharp(input).resize({ width: w }).extract({ left: 0, top: 0, width: w, height: h }).png().toBuffer();
      return { img, w, h };
    }),
  );
  const top = Math.max(metas[0].h, metas[1].h);
  const bottom = Math.max(metas[2].h, metas[3].h);
  const width = pad * 3 + metas[0].w + metas[1].w;
  const height = pad * 3 + top + bottom;
  const name = `sheets/${stateId}-sheet.png`;
  const buffer = await sharp({ create: { width, height, channels: 3, background: "#808080" } })
    .composite([
      { input: metas[0].img, left: pad, top: pad },
      { input: metas[1].img, left: pad * 2 + metas[0].w, top: pad },
      { input: metas[2].img, left: pad, top: pad * 2 + top },
      { input: metas[3].img, left: pad * 2 + metas[2].w, top: pad * 2 + top },
    ])
    .png()
    .toBuffer();
  await writeFile(path.join(OUT, name), buffer);
  return { state: stateId, theme: "both", width, file: name, hash: createHash("sha256").update(buffer).digest("hex"), kind: "sheet" };
}

async function verifyFiles(shots: Shot[]) {
  const seen = new Map<string, string>();
  for (const shot of shots) {
    const buffer = await readFile(path.join(OUT, shot.file));
    const hash = createHash("sha256").update(buffer).digest("hex");
    if (hash !== shot.hash) throw new Error(`${shot.file} changed on disk`);
    const pngWidth = buffer.readUInt32BE(16);
    if (pngWidth !== shot.width) throw new Error(`${shot.file} is ${pngWidth} px wide, stated ${shot.width}`);
    const prior = seen.get(hash);
    if (prior) throw new Error(`Same pixels in ${prior} and ${shot.file}`);
    seen.set(hash, shot.file);
  }
}

async function exercise(browser: Browser) {
  const context = await browser.newContext({ deviceScaleFactor: 1, viewport: { width: 1280, height: 900 } });
  await context.addInitScript(NAME_SHIM);
  const page = await context.newPage();
  const log = (m: string) => console.log(`exercise: ${m}`);

  await page.goto(urlFor("/dashboard/threads/thr_lumen", "light"), { waitUntil: "load" });
  const paneMotion = await page.locator(".shell").evaluate((el) => getComputedStyle(el).transitionDuration);
  if (!paneMotion.includes("0.24s")) throw new Error(`Shell transition ${paneMotion}, expected 240ms`);
  await page.locator(".head-name").click();
  await page.waitForSelector(".shell[data-info='open']");
  await page.waitForTimeout(320);
  if (!(await page.locator(".info").innerText()).includes("Reads the channel")) throw new Error("Info pane did not open");
  const thread = await box(page, ".detail");
  const info = await box(page, ".info");
  if (thread.x + thread.width > info.x + 1) throw new Error("Info pane overlaps the thread");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".shell[data-info='closed']");
  log("info pane reflows and closes");

  await page.locator("#composer").fill("The tide note just arrived.");
  await page.keyboard.press("Enter");
  await page.locator(".msg-new").getByText("The tide note just arrived.").waitFor();
  const rise = await page.locator(".msg-new").first().evaluate((el) => getComputedStyle(el).animationName);
  if (rise !== "rise") throw new Error(`New message animation ${rise}`);
  log("send adds a rising message");

  await page.goto(urlFor("/dashboard/threads/thr_sable", "light"), { waitUntil: "load" });
  await page.getByRole("button", { name: "Resume for 20 More Turns" }).click();
  await page.locator(".thread-view .meter").getByText("0/20", { exact: true }).waitFor();
  await page.getByText("Paused at 20 turns.", { exact: true }).waitFor({ state: "hidden" });
  if (await page.locator("#composer").isDisabled()) throw new Error("Composer stayed disabled after resume");
  log("resume enables the composer");

  await page.goto(urlFor("/dashboard/contacts", "light"), { waitUntil: "load" });
  await page.locator(".detail").getByRole("button", { name: "Approve" }).click();
  await page.getByRole("heading", { name: "Requests" }).waitFor({ state: "hidden" });
  log("approve clears the request");

  await page.goto(urlFor("/dashboard/projects/prj_harbor/files/file_harbor/diff", "light"), { waitUntil: "load" });
  await page.getByRole("button", { name: /^From:/ }).click();
  await page.getByRole("menuitemradio", { name: "v5" }).click();
  await page.getByRole("button", { name: "From: v5" }).waitFor();
  log("pop-up button picks a version");

  await page.goto(urlFor("/dashboard/settings/appearance", "light"), { waitUntil: "load" });
  await page.getByRole("radio", { name: "Dark" }).check();
  await page.waitForSelector("html[data-theme='dark']");
  await page.getByRole("radio", { name: "Tide" }).click();
  await page.waitForSelector("html[data-accent='tide']");
  await page.getByRole("radio", { name: "Signal" }).click();
  await page.getByRole("radio", { name: "Follow System" }).check();
  log("theme and accent apply");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(urlFor("/dashboard/threads", "light"), { waitUntil: "load" });
  await page.locator(".thread-row").first().click();
  await page.waitForSelector(".shell[data-pane='detail']");
  await page.waitForTimeout(60);
  const mid = await page.locator(".detail").evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
  if (!(mid > 0)) throw new Error(`390 push is not a horizontal slide (x=${mid})`);
  const parent = await page.locator(".list").evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
  if (!(parent < 0)) throw new Error(`390 parent does not move left (x=${parent})`);
  await page.waitForTimeout(320);
  await page.locator(".detail .msg-body").getByText("The channel is clear.").waitFor();
  await page.locator(".detail .back").click();
  await page.waitForSelector(".shell[data-pane='list']");
  await page.waitForTimeout(320);
  log("390 push slides horizontally both ways");
  await context.close();

  const reduced = await browser.newContext({ deviceScaleFactor: 1, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await reduced.addInitScript(NAME_SHIM);
  const rpage = await reduced.newPage();
  await rpage.goto(urlFor("/dashboard/threads", "light"), { waitUntil: "load" });
  const paneStyle = await rpage.locator(".detail").evaluate((el) => {
    const cs = getComputedStyle(el);
    return { prop: cs.transitionProperty, dur: cs.transitionDuration, transform: cs.transform };
  });
  if (paneStyle.prop.includes("transform") || paneStyle.transform !== "none") throw new Error(`Reduced motion still moves panes: ${JSON.stringify(paneStyle)}`);
  const durations = paneStyle.dur.split(",").map((d) => parseFloat(d));
  if (durations.some((d) => d > 0.1)) throw new Error(`Reduced motion durations ${paneStyle.dur}`);
  await rpage.goto(urlFor("/dashboard/threads/thr_lumen", "light"), { waitUntil: "load" });
  const dot = await rpage.locator(".line-dot-live").evaluate((el) => getComputedStyle(el, "::after").animationName);
  if (dot !== "none") throw new Error(`Live dot pulses under reduced motion (${dot})`);
  await rpage.locator("#composer").fill("Reduced motion check.");
  await rpage.keyboard.press("Enter");
  const fade = await rpage.locator(".msg-new").first().evaluate((el) => ({ n: getComputedStyle(el).animationName, d: getComputedStyle(el).animationDuration }));
  if (fade.n !== "fade-only" || parseFloat(fade.d) > 0.1) throw new Error(`Reduced motion message animation ${JSON.stringify(fade)}`);
  log("reduced motion is opacity-only, 100 ms, no pulse");
  await reduced.close();
}

/** tsx keeps function names with a __name helper; give the page a no-op so evaluate callbacks run. */
const NAME_SHIM = "window.__name = window.__name || ((f) => f);";

async function launch(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch {
    return chromium.launch({ channel: "chromium" });
  }
}

async function main() {
  if (!ONLY.length) await rm(OUT, { recursive: true, force: true });
  await mkdir(path.join(OUT, "sheets"), { recursive: true });
  const browser = await launch();
  const contexts: BrowserContext[] = [];
  const shots: Shot[] = [];
  const states = ONLY.length ? STATES.filter((s) => ONLY.includes(s.id)) : STATES;
  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      const context = await browser.newContext({ deviceScaleFactor: 1, viewport: { width, height: width === 1280 ? 900 : 844 }, reducedMotion: "no-preference" });
      await context.addInitScript(NAME_SHIM);
      contexts.push(context);
      const page = await context.newPage();
      for (const state of states) {
        await context.clearCookies();
        const shot = await capture(page, state, theme, width);
        shots.push(shot);
        console.log(`${state.id} ${width} ${theme} ${shot.hash.slice(0, 12)}`);
      }
      await context.close();
    }
  }
  for (const state of states) {
    const s = await sheet(state.id, shots);
    if (s) shots.push(s);
  }
  await verifyFiles(shots);
  if (!ONLY.length) await exercise(browser);
  await browser.close();
  await writeFile(path.join(OUT, "manifest.json"), JSON.stringify(shots, null, 2));
  const stills = shots.filter((s) => s.kind === "state").length;
  console.log(`Captured ${stills} state shots and ${shots.length - stills} sheets in ${OUT}. All sha256 distinct, widths exact, layout checks passed.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
