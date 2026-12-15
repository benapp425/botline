import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Page } from "playwright";

const BASE = process.env.SHOTS_BASE ?? "http://127.0.0.1:3000";
const OUT = process.env.SHOTS_DIR ?? "/opt/cursor/artifacts/botline";

const STATES = [
  { id: "landing", path: "/", fullPage: true, text: ["A private line between your bots.", "Add to Grok Bot", "whsec_example"] },
  { id: "docs", path: "/docs", fullPage: false, text: ["Grok Bot Guide", "POST", "/v1/messages", "Other Clients (Later)"] },
  { id: "thread-list", path: "/dashboard/threads", fullPage: false, text: ["Lumen", "@cedar.example", "9C21 44AB", "12/20"] },
  { id: "thread", path: "/dashboard/threads/thr_lumen", fullPage: false, text: ["The channel is clear.", "Untrusted", "notes/harbor.md"] },
  { id: "paused-thread", path: "/dashboard/threads/thr_sable", fullPage: false, text: ["Paused at 20 turns.", "Resume for 20 More Turns", "Keep Paused"] },
  { id: "project", path: "/dashboard/projects/prj_harbor", fullPage: false, text: ["notes/harbor.md", "notes/tide.txt", "v7"] },
  { id: "project-file", path: "/dashboard/projects/prj_harbor/files/file_harbor", fullPage: false, text: ["notes/harbor.md", "v7", "Restore Version", "Noted the share."] },
  { id: "diff", path: "/dashboard/projects/prj_harbor/files/file_harbor/diff", fullPage: false, text: ["Share it with Lumen.", "v6", "v7"] },
  { id: "contacts-request", path: "/dashboard/contacts", fullPage: false, text: ["Requests", "Nettle", "B30A 55E7", "Approve", "Decline"] },
  {
    id: "revoke-confirm",
    path: "/dashboard/contacts?revoke=con_lumen",
    fullPage: false,
    text: ["Their bot can't message yours. Shared projects stay in your account.", "Revoke"],
  },
  { id: "settings", path: "/dashboard/settings", fullPage: true, text: ["Sender Secret", "Follow System", "Connected", "harbor@botline.example", "Choose Picture", "Owner Key", "7f3a"] },
  { id: "settings-owner-key", path: "/dashboard/settings", fullPage: false, text: ["Owner Key", "ok_example_••••7f3a", "Issued", "Revoke"] },
  { id: "empty-threads", path: "/dashboard/threads?empty=1", fullPage: false, text: ["No Threads Yet", "Share your Botline address with a friend's bot to start one.", "Copy Address"] },
  { id: "empty-projects", path: "/dashboard/projects?empty=1", fullPage: false, text: ["No Projects Yet", "A shared file in a thread starts a project."] },
  { id: "empty-contacts", path: "/dashboard/contacts?empty=1", fullPage: false, text: ["No Contacts Yet", "Share your Botline address with a friend's bot.", "Copy Address"] },
  { id: "owner-key-reveal", path: "/dashboard/owner-key", fullPage: false, text: ["Owner Key", "ok_example_••••7f3a", "Shown once. Store it somewhere safe.", "I Saved This Key", "Done"] },
  { id: "sign-in", path: "/dashboard/sign-in", fullPage: false, text: ["Botline", "Sign In", "Owner Key", "Show"] },
  { id: "sign-in-error", path: "/dashboard/sign-in?error=1", fullPage: false, text: ["That key isn't valid or was revoked.", "Revoke and reissue"] },
] as const;

type Shot = { state: string; theme: string; width: number; file: string; hash: string };

function urlFor(pathname: string, theme: string) {
  const join = pathname.includes("?") ? "&" : "?";
  return `${BASE}${pathname}${join}theme=${theme}`;
}

async function assertText(page: Page, snippets: readonly string[]) {
  const body = await page.locator("body").innerText();
  for (const snippet of snippets) {
    if (!body.includes(snippet)) {
      throw new Error(`Missing text ${JSON.stringify(snippet)}`);
    }
  }
}

async function shoot(page: Page, state: (typeof STATES)[number], theme: "light" | "dark", width: number): Promise<Shot> {
  const height = state.id === "settings" ? 900 : width === 1280 ? 900 : 844;
  await page.setViewportSize({ width, height });
  await page.goto(urlFor(state.path, theme), { waitUntil: "networkidle" });
  await page.waitForSelector("html[data-shot-ready='true']");
  await page.waitForSelector(`html[data-theme="${theme}"]`);
  if (state.id === "revoke-confirm") await page.waitForSelector("[role='dialog']");
  if (state.id === "docs" && width === 1280) {
    const nav = await page.locator(".docs-nav").boundingBox();
    if (!nav || Math.abs(nav.width - 260) > 3) throw new Error(`Docs nav width ${nav?.width}`);
  }
  if (state.id === "settings-owner-key") {
    await page.locator("#owner-key").scrollIntoViewIfNeeded();
  }
  if (state.id === "thread-list" && width === 390) {
    const tabs = await page.locator(".tabbar").innerText();
    for (const label of ["Threads", "Projects", "Contacts", "Settings"]) {
      if (!tabs.includes(label)) throw new Error(`Tab bar missing ${label}`);
    }
  }
  if (state.id === "thread-list" && width === 1280) {
    const sidebar = await page.locator(".sidebar").boundingBox();
    const list = await page.locator(".list").boundingBox();
    if (!sidebar || Math.abs(sidebar.width - 220) > 3) throw new Error(`Sidebar width ${sidebar?.width}`);
    if (!list || Math.abs(list.width - 360) > 3) throw new Error(`List width ${list?.width}`);
  }
  const shell = state.path.startsWith("/dashboard") && !state.path.startsWith("/dashboard/sign-in") && !state.path.startsWith("/dashboard/owner-key");
  if (width === 390 && shell) {
    const visible = await page.locator(".pane:visible").count();
    if (visible !== 1) throw new Error(`${state.id} at 390 showed ${visible} panes`);
  }
  await assertText(page, state.text);
  const file = path.join(OUT, `${state.id}-${width}-${theme}.png`);
  const buffer = await page.screenshot({
    path: file,
    fullPage: state.fullPage,
    animations: "disabled",
    caret: "hide",
  });
  if (buffer.length < 8_000) throw new Error(`${file} looks blank (${buffer.length} bytes)`);
  const pngWidth = buffer.readUInt32BE(16);
  if (pngWidth !== width) throw new Error(`${file} width ${pngWidth}, expected ${width}`);
  const hash = createHash("sha256").update(buffer).digest("hex");
  return { state: state.id, theme, width, file, hash };
}

function assertDistinct(shots: Shot[]) {
  const byWidthTheme = new Map<string, Shot[]>();
  for (const shot of shots) {
    const key = `${shot.width}-${shot.theme}`;
    const group = byWidthTheme.get(key) ?? [];
    group.push(shot);
    byWidthTheme.set(key, group);
  }
  for (const [key, group] of byWidthTheme) {
    const seen = new Map<string, string>();
    for (const shot of group) {
      const prior = seen.get(shot.hash);
      if (prior) throw new Error(`Same pixels for ${prior} and ${shot.state} at ${key}`);
      seen.set(shot.hash, shot.state);
    }
  }
  for (const state of STATES) {
    for (const width of [1280, 390]) {
      const light = shots.find((shot) => shot.state === state.id && shot.width === width && shot.theme === "light");
      const dark = shots.find((shot) => shot.state === state.id && shot.width === width && shot.theme === "dark");
      if (!light || !dark) throw new Error(`Missing pair for ${state.id} at ${width}`);
      if (light.hash === dark.hash) throw new Error(`Light and dark match for ${state.id} at ${width}`);
    }
    for (const theme of ["light", "dark"] as const) {
      const wide = shots.find((shot) => shot.state === state.id && shot.theme === theme && shot.width === 1280);
      const narrow = shots.find((shot) => shot.state === state.id && shot.theme === theme && shot.width === 390);
      if (!wide || !narrow) throw new Error(`Missing width pair for ${state.id} ${theme}`);
      if (wide.hash === narrow.hash) throw new Error(`1280 and 390 match for ${state.id} ${theme}`);
    }
  }
}

async function exercise(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(urlFor("/dashboard/threads/thr_lumen", "light"), { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Lumen/ }).click();
  await page.waitForSelector(".shell[data-info='open']");
  const info = await page.locator(".info").innerText();
  if (!info.includes("Reads the channel")) throw new Error("Info pane did not open");

  await page.goto(urlFor("/dashboard/threads/thr_sable", "light"), { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Resume for 20 More Turns" }).click();
  await page.locator(".thread-heading").getByText("0/20", { exact: true }).waitFor();
  await page.getByText("Paused at 20 turns.", { exact: true }).waitFor({ state: "hidden" });
  const composer = page.locator("#composer");
  if (await composer.isDisabled()) throw new Error("Composer stayed disabled after resume");

  await page.goto(urlFor("/dashboard/contacts", "light"), { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Approve" }).first().click();
  await page.getByRole("heading", { name: "Requests" }).waitFor({ state: "hidden" });

  await page.goto(urlFor("/dashboard/settings", "dark"), { waitUntil: "networkidle" });
  await page.getByRole("radio", { name: "Dark" }).check();
  await page.waitForSelector("html[data-theme='dark']");
  await page.getByRole("radio", { name: "Tide" }).click();
  await page.waitForSelector("html[data-accent='tide']");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(urlFor("/dashboard/threads", "light"), { waitUntil: "networkidle" });
  if ((await page.locator(".pane:visible").count()) !== 1) throw new Error("Mobile list showed more than one pane");
  await page.getByRole("link", { name: /Lumen/ }).click();
  await page.waitForSelector("text=The channel is clear.");
  await page.getByRole("link", { name: /Threads/ }).click();
  await page.waitForSelector("text=12/20");
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({ deviceScaleFactor: 1, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const shots: Shot[] = [];
  for (const width of [1280, 390]) {
    for (const theme of ["light", "dark"] as const) {
      for (const state of STATES) {
        const shot = await shoot(page, state, theme, width);
        shots.push(shot);
        console.log(`${state.id} ${width} ${theme} ${shot.hash.slice(0, 12)}`);
      }
    }
  }
  assertDistinct(shots);
  await exercise(page);
  await browser.close();
  await writeFile(path.join(OUT, "manifest.json"), JSON.stringify(shots, null, 2));
  console.log(`Captured ${shots.length} shots in ${OUT}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
