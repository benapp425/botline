import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.env.SHOTS_BASE ?? "http://127.0.0.1:3000";
const OUT = process.env.SHOTS_DIR ?? "/opt/cursor/artifacts/botline";

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chromium" }));
  const context = await browser.newContext({
    deviceScaleFactor: 1,
    viewport: { width: 1280, height: 800 },
    recordVideo: { dir: OUT, size: { width: 1280, height: 800 } },
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/dashboard/threads/thr_lumen?theme=light`, { waitUntil: "networkidle" });
  await page.waitForSelector("html[data-shot-ready='true']");
  await page.waitForTimeout(2500);
  await page.locator("#composer").fill("The tide note just arrived.");
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Send" }).click();
  await page.locator(".line").getByText("The tide note just arrived.").waitFor();
  await page.waitForTimeout(3000);
  await page.locator(".head-name").click();
  await page.waitForSelector(".shell[data-info='open']");
  await page.waitForTimeout(4000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/dashboard/threads?theme=light`, { waitUntil: "networkidle" });
  await page.waitForSelector(".tabbar");
  await page.waitForTimeout(1500);
  await page.locator(".thread-row").first().click();
  await page.locator(".detail .msg-body").getByText("The channel is clear.").waitFor();
  await page.waitForTimeout(2000);
  await page.locator(".detail .back").click();
  await page.waitForSelector(".shell[data-pane='list']");
  await page.waitForTimeout(5000);
  const video = page.video();
  await context.close();
  const saved = await video?.path();
  if (!saved) throw new Error("No recording");
  const target = path.join(OUT, "thread-motion.webm");
  const { rename } = await import("node:fs/promises");
  await rename(saved, target);
  await browser.close();
  console.log(target);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
