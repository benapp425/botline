/**
 * Motion recordings for Design (S7 and R3-3): the 390 push and the Info pane, and the 1280 Info pane reflow.
 *
 *   SHOTS_BASE=http://127.0.0.1:3310 SHOTS_DIR=/workspace/botline/shots-ui-v4 npx tsx scripts/record.ts
 *
 * Writes motion-390-push-info.webm and motion-1280-info.webm, and adds them
 * (with sha256) to manifest.json when the capture already wrote one.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";

const BASE = process.env.SHOTS_BASE ?? "http://127.0.0.1:3000";
const OUT = process.env.SHOTS_DIR ?? "/workspace/botline/shots-ui-v4";
if (/shots-ui-v3\/?$/.test(OUT)) throw new Error("Round 4 must not write into shots-ui-v3");

async function record(browser: Browser, name: string, width: number, height: number, script: (page: Page) => Promise<void>) {
  const scratch = path.join(OUT, `.video-${name}`);
  await mkdir(scratch, { recursive: true });
  const context = await browser.newContext({
    deviceScaleFactor: 1,
    viewport: { width, height },
    reducedMotion: "no-preference",
    recordVideo: { dir: scratch, size: { width, height } },
  });
  const page = await context.newPage();
  await script(page);
  const video = page.video();
  await context.close();
  const saved = await video?.path();
  if (!saved) throw new Error(`No recording for ${name}`);
  const target = path.join(OUT, `${name}.webm`);
  await rename(saved, target);
  await rm(scratch, { recursive: true, force: true });
  const bytes = await readFile(target);
  if (bytes.length < 20_000) throw new Error(`${name}.webm looks empty (${bytes.length} bytes)`);
  return { state: name, theme: "light", width, file: `${name}.webm`, hash: createHash("sha256").update(bytes).digest("hex"), kind: "video" as const };
}

async function ready(page: Page, url: string) {
  await page.goto(`${BASE}${url}`, { waitUntil: "load" });
  await page.waitForSelector("html[data-shot-ready='true']");
  await page.evaluate(() => document.fonts.ready);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chromium" }));
  const videos = [];

  videos.push(
    await record(browser, "motion-390-push-info", 390, 844, async (page) => {
      await ready(page, "/dashboard/threads?theme=light");
      await page.waitForTimeout(1200);
      await page.locator(".thread-row").first().click();
      await page.waitForSelector(".shell[data-pane='detail']");
      await page.waitForTimeout(1400);
      await page.locator(".detail .info-toggle").click();
      await page.waitForSelector(".shell[data-pane='info']");
      await page.waitForTimeout(1600);
      await page.getByRole("button", { name: "Done" }).click();
      await page.waitForSelector(".shell[data-pane='detail']");
      await page.waitForTimeout(1400);
      await page.locator(".detail .back").click();
      await page.waitForSelector(".shell[data-pane='list']");
      await page.waitForTimeout(1200);
      await page.locator(".thread-row").nth(1).click();
      await page.waitForSelector(".shell[data-pane='detail']");
      await page.waitForTimeout(1200);
      await page.locator(".detail .back").click();
      await page.waitForTimeout(1400);
    }),
  );

  videos.push(
    await record(browser, "motion-1280-info", 1280, 900, async (page) => {
      await ready(page, "/dashboard/threads/thr_lumen?theme=light");
      await page.waitForTimeout(1200);
      await page.locator(".detail .info-toggle").click();
      await page.waitForSelector(".shell[data-info='open']");
      await page.waitForTimeout(1800);
      await page.keyboard.press("Escape");
      await page.waitForSelector(".shell[data-info='closed']");
      await page.waitForTimeout(1400);
      await page.locator("#composer").fill("The tide note just arrived.");
      await page.keyboard.press("Enter");
      await page.locator(".detail .msg-body").getByText("The tide note just arrived.").waitFor();
      await page.waitForTimeout(1600);
    }),
  );
  await browser.close();

  const manifestPath = path.join(OUT, "manifest.json");
  const manifest = await readFile(manifestPath, "utf8")
    .then((text) => JSON.parse(text) as Array<{ file: string }>)
    .catch(() => null);
  if (manifest) {
    const kept = manifest.filter((entry) => !entry.file.endsWith(".webm"));
    await writeFile(manifestPath, JSON.stringify([...kept, ...videos], null, 2));
  }
  for (const video of videos) console.log(`${path.join(OUT, video.file)} ${video.hash.slice(0, 12)}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
