/**
 * Round 4 capture: every state at 1280x900 and 390x844, light and dark.
 *
 *   SHOTS_BASE=http://127.0.0.1:3310 SHOTS_DIR=/workspace/botline/shots-ui-v4 npm run shots
 *
 * Fails when two images share a sha256 (globally), when a PNG is not
 * exactly its stated width, when a `.handle` overflows or is clipped, when a
 * table or list is wider than its container, when the page scrolls
 * sideways, when visible text is under WCAG AA contrast or uses --ink-3,
 * when the docs show placeholder content, or when axe reports a serious or
 * critical violation. SHOTS_ONLY=thread,docs limits the run while iterating
 * (the global checks still run over what was captured).
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { ownerKeyForCopy } from "../ui/mock/owner-key";

/** The example key as Copy gives it: no spaces. Built from the mock so no key-shaped literal sits in this file. */
const UNSPACED_KEY = ownerKeyForCopy();

const BASE = process.env.SHOTS_BASE ?? "http://127.0.0.1:3000";
const OUT = process.env.SHOTS_DIR ?? "/workspace/botline/shots-ui-v4";
if (/shots-ui-v3\/?$/.test(OUT)) throw new Error("Round 4 must not write into shots-ui-v3");
/** Iteration aid: SHOTS_KEEP_GOING=1 reports every failing state, then still fails the run. */
const KEEP_GOING = process.env.SHOTS_KEEP_GOING === "1";
const failures: string[] = [];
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
  /** Smallest PNG that still counts as rendered (quiet skeletons compress small). */
  minBytes?: number;
  /** Only these widths (default both). */
  widths?: Width[];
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


/** R3-1: no placeholder text in the docs, every Response is a real sample, GET and DELETE carry no Request. */
async function assertDocsContent(page: Page) {
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    const text = document.body.innerText;
    for (const banned of ["Body fields follow", "No path parameters", "No body."]) if (text.includes(banned)) out.push(`docs contain "${banned}"`);
    const sections = Array.from(document.querySelectorAll<HTMLElement>(".docs-prose section[data-docs-section]")).filter((s) => s.querySelector(".endpoint"));
    if (sections.length < 40) out.push(`only ${sections.length} endpoint sections`);
    for (const section of sections) {
      const method = section.querySelector(".endpoint .method")?.textContent?.trim() ?? "";
      const summary = (section.querySelector(".endpoint + p")?.textContent ?? "").split(" Auth:")[0].trim();
      const blocks = Array.from(section.querySelectorAll<HTMLElement>(".docs-inline-code .code-block"));
      const titles = blocks.map((b) => b.querySelector("header span")?.textContent?.trim());
      const response = blocks.find((b) => b.querySelector("header span")?.textContent?.trim() === "Response");
      const label = section.querySelector(".endpoint-label")?.textContent ?? section.id;
      if (!response) out.push(`${label}: no Response`);
      else {
        const body = (response.querySelector("pre")?.textContent ?? "").trim();
        if (!body || body === summary || body.length < 12) out.push(`${label}: Response is a placeholder (${body.slice(0, 40)})`);
      }
      if ((method === "GET" || method === "DELETE") && titles.includes("Request")) out.push(`${label}: ${method} shows a Request panel`);
      if (section.querySelector(".params td") && section.querySelector(".params")?.textContent?.includes("No")) {
        const rows = Array.from(section.querySelectorAll(".params tbody tr")).map((r) => r.textContent ?? "");
        if (rows.some((r) => /^[-–—\s]+/.test(r))) out.push(`${label}: dash row in parameters`);
      }
    }
    return out;
  });
  if (problems.length) throw new Error(`docs content: ${problems.slice(0, 8).join("; ")}`);
}

/** R3-2: at 390 error codes and parameter names sit on one line, and a path never splits inside a segment. */
async function assertDocsWrap(page: Page) {
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    const lines = (node: Element) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const tops = new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top)));
      return tops.size;
    };
    for (const td of Array.from(document.querySelectorAll(".docs-prose .errors td:nth-child(2), .docs-prose .params td.mono"))) {
      if (lines(td) > 1) out.push(`${td.textContent} wraps`);
    }
    for (const path of Array.from(document.querySelectorAll(".docs-prose .endpoint .path"))) {
      const range = document.createRange();
      for (const node of Array.from(path.childNodes)) {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent) continue;
        range.selectNodeContents(node);
        const tops = new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top)));
        if (tops.size > 1) out.push(`path segment "${node.textContent}" splits`);
      }
    }
    return out;
  });
  if (problems.length) throw new Error(`docs wrap at 390: ${problems.slice(0, 6).join("; ")}`);
}

/**
 * R3-5: every visible text node meets WCAG AA against its composited
 * background (4.5, or 3 for large text), no text uses --ink-3, and
 * placeholders meet 4.5 too. Disabled controls are exempt, as WCAG allows.
 */
async function assertContrast(page: Page, label: string) {
  const problems = await page.evaluate(() => {
    type RGBA = [number, number, number, number];
    const parse = (c: string): RGBA | null => {
      let m = c.match(/^rgba?\(([^)]+)\)/);
      if (m) {
        const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        return [p[0], p[1], p[2], p[3] ?? 1];
      }
      m = c.match(/^color\(srgb ([^)]+)\)/);
      if (m) {
        const p = m[1].split(/[\s/]+/).filter(Boolean).map(Number);
        return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1];
      }
      return null;
    };
    const over = (top: RGBA, bottom: RGBA): RGBA => {
      const a = top[3] + bottom[3] * (1 - top[3]);
      if (a === 0) return [0, 0, 0, 0];
      return [0, 1, 2].map((i) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a).concat(a) as RGBA;
    };
    const lum = (c: RGBA) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    const ratio = (a: RGBA, b: RGBA) => {
      const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
      return (x + 0.05) / (y + 0.05);
    };
    const backgroundOf = (el: Element): RGBA | null => {
      const chain: RGBA[] = [];
      let node: Element | null = el;
      while (node) {
        const cs = getComputedStyle(node);
        if (cs.backgroundImage !== "none" && !node.matches("html, body")) return null;
        const c = parse(cs.backgroundColor);
        if (c && c[3] > 0) {
          chain.push(c);
          if (c[3] >= 1) break;
        }
        node = node.parentElement;
      }
      let result: RGBA = [255, 255, 255, 1];
      for (let i = chain.length - 1; i >= 0; i -= 1) result = over(chain[i], result);
      return result;
    };
    const opacityOf = (el: Element) => {
      let o = 1;
      for (let node: Element | null = el; node; node = node.parentElement) o *= Number(getComputedStyle(node).opacity);
      return o;
    };
    const ink3 = parse(
      (() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--ink-3)";
        document.body.append(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      })(),
    );
    const same = (a: RGBA | null, b: RGBA | null) => Boolean(a && b && [0, 1, 2].every((i) => Math.abs(a[i] - b[i]) < 1.5));
    const out: string[] = [];
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let text: Node | null;
    while ((text = walker.nextNode())) {
      const el = text.parentElement;
      if (!el || seen.has(el) || !text.textContent?.trim()) continue;
      seen.add(el);
      if (el.closest(".sr, [aria-hidden='true'], [inert], script, style, svg, .skel, .pane-ghost, .specimen-label")) continue;
      if (el.closest(":disabled, [aria-disabled='true'], [data-disabled='true']")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility !== "visible") continue;
      if (opacityOf(el) < 0.99) continue;
      const bg = backgroundOf(el);
      const fg = parse(cs.color);
      if (!bg || !fg) continue;
      if (same(fg, ink3)) out.push(`uses --ink-3: "${text.textContent.trim().slice(0, 30)}"`);
      const color = over(fg, bg);
      const size = parseFloat(cs.fontSize);
      const bold = Number(cs.fontWeight) >= 700;
      const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      const r = ratio(color, bg);
      if (r < need - 0.01) out.push(`"${text.textContent.trim().slice(0, 30)}" ${r.toFixed(2)} < ${need} (${cs.color} on ${bg.map((v) => Math.round(v)).join(",")})`);
    }
    for (const field of Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input[placeholder], textarea[placeholder]"))) {
      if (field.disabled || !field.placeholder || field.value) continue;
      const rect = field.getBoundingClientRect();
      if (rect.width === 0 || field.closest("[inert], [aria-hidden='true']")) continue;
      const fg = parse(getComputedStyle(field, "::placeholder").color);
      const bg = backgroundOf(field);
      if (!fg || !bg) continue;
      if (same(fg, ink3)) out.push(`placeholder "${field.placeholder}" uses --ink-3`);
      const r = ratio(over(fg, bg), bg);
      if (r < 4.49) out.push(`placeholder "${field.placeholder}" ${r.toFixed(2)} < 4.5`);
    }
    return out;
  });
  if (problems.length) throw new Error(`${label} contrast: ${problems.slice(0, 8).join("; ")}`);
}

/** axe-core over the page; serious and critical violations fail the run. */
async function assertAxe(page: Page, label: string) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"]).analyze();
  const bad = result.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  axeTotals.runs += 1;
  for (const v of result.violations) {
    const key = `${v.impact ?? "unknown"}:${v.id}`;
    axeTotals.byImpact[key] = (axeTotals.byImpact[key] ?? 0) + 1;
    if (process.env.SHOTS_AXE_VERBOSE === "1") console.log(`axe ${label} ${key}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`);
  }
  if (bad.length) {
    const detail = bad.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`).join("; ");
    throw new Error(`${label} axe: ${detail}`);
  }
}
const axeTotals: { runs: number; byImpact: Record<string, number> } = { runs: 0, byImpact: {} };

/** R3-6: the drawn "l" matches the font's own "l" (ascender height, stem width); the station shows only from 32 px. */
async function assertWordmarks(page: Page) {
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    const ctx = document.createElement("canvas").getContext("2d");
    for (const mark of Array.from(document.querySelectorAll<HTMLElement>(".specimen .wordmark"))) {
      const cs = getComputedStyle(mark);
      const px = parseFloat(cs.fontSize);
      const stem = mark.querySelector<HTMLElement>(".wordmark-l")?.getBoundingClientRect();
      const station = mark.querySelector<HTMLElement>(".wordmark-station");
      if (!stem || !ctx) {
        out.push(`${px}px: no stem`);
        continue;
      }
      ctx.font = `${cs.fontWeight} ${px}px ${cs.fontFamily}`;
      const ascent = ctx.measureText("l").actualBoundingBoxAscent;
      if (Math.abs(stem.height - ascent) > Math.max(1.5, ascent * 0.12)) out.push(`${px}px: stem ${stem.height.toFixed(1)} vs font l ${ascent.toFixed(1)}`);
      if (stem.width < 1.9 || stem.width > px * 0.12) out.push(`${px}px: stem width ${stem.width.toFixed(2)}`);
      const shown = station ? getComputedStyle(station).display !== "none" : false;
      if (px < 32 && shown) out.push(`${px}px: station shows under 32 px`);
      if (px >= 32 && !shown) out.push(`${px}px: station missing`);
      if (shown && station) {
        const dot = station.getBoundingClientRect();
        const centre = dot.top + dot.height / 2;
        if (centre < stem.top + stem.height * 0.35 || centre > stem.bottom - stem.height * 0.3) out.push(`${px}px: station is not on the stem at mid-height`);
        /* The "i" dot sits above the x-height; the station must stay below it. */
        ctx.font = `${cs.fontWeight} ${px}px ${cs.fontFamily}`;
        const xHeight = ctx.measureText("x").actualBoundingBoxAscent;
        if (stem.bottom - dot.top > xHeight + 1) out.push(`${px}px: station reaches above the x-height, next to the i dot`);
      }
      if (mark.getAttribute("aria-label") !== "Botline") out.push(`${px}px: no accessible name`);
    }
    return out;
  });
  if (problems.length) throw new Error(`wordmark: ${problems.join("; ")}`);
}

async function showSpecimens(page: Page) {
  await page.evaluate(() => {
    const source = document.querySelector(".site-header .wordmark");
    if (!source) throw new Error("No wordmark");
    const host = document.createElement("div");
    host.className = "specimen";
    host.setAttribute("aria-label", "Wordmark sizes");
    host.setAttribute("role", "region");
    Object.assign(host.style, {
      position: "fixed",
      inset: "0",
      zIndex: "100",
      background: "var(--paper)",
      display: "grid",
      alignContent: "center",
      justifyItems: "start",
      gap: "28px",
      padding: "24px 32px",
    });
    for (const [px, cls] of [
      [20, "sm"],
      [24, "md"],
      [32, "lg"],
      [64, "xl"],
    ] as const) {
      const row = document.createElement("div");
      Object.assign(row.style, { display: "flex", alignItems: "baseline", gap: "20px" });
      const label = document.createElement("span");
      label.className = "muted";
      label.textContent = `${px} px`;
      label.style.width = "52px";
      const clone = source.cloneNode(true) as HTMLElement;
      clone.className = `wordmark wordmark-${cls}`;
      clone.style.fontSize = `${px}px`;
      row.append(label, clone);
      host.append(row);
    }
    document.body.append(host);
  });
}

async function centreX(page: Page, selector: string) {
  const b = await box(page, selector);
  return b.x + b.width / 2;
}

async function bg(page: Page, selector: string) {
  return (await visibleFirst(page, selector)).evaluate((el) => getComputedStyle(el).backgroundColor);
}

const STATES: State[] = [
  {
    id: "landing",
    path: "/",
    fullPage: true,
    text: ["A private line between your bots.", "Add to Grok Bot", "whsec_example", "Sender Secret"],
    absent: ["Sender key", "Cmd+Shift+I", "Operational"],
    check: async (page, width) => {
      if (await page.locator("a[href='/status']").count()) throw new Error("Landing still links to /status (R3-4)");
      if (width === 1280) {
        const artifacts = await page.locator(".station-aside .artifact").evaluateAll((nodes) => nodes.map((n) => Math.round(n.getBoundingClientRect().width)));
        if (artifacts.length !== 3 || artifacts.some((w) => Math.abs(w - 360) > 2)) throw new Error(`Landing station artifacts ${artifacts.join(",")} (R3-14)`);
      }
    },
  },
  {
    id: "wordmark-specimen",
    path: "/",
    text: ["20 px", "24 px", "32 px", "64 px"],
    setup: (page) => showSpecimens(page),
    check: (page) => assertWordmarks(page),
  },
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
        const mask = await page.locator(".docs-nav-scroll").evaluate((el) => {
          const cs = getComputedStyle(el);
          return cs.maskImage || cs.getPropertyValue("-webkit-mask-image");
        });
        if (!mask.includes("linear-gradient") || !mask.includes("28px")) throw new Error(`Docs 390 nav has no right fade (R3-13): ${mask}`);
      }
    },
  },
  {
    id: "docs-full",
    path: "/docs",
    fullPage: true,
    text: ["Grok Bot Guide", "Send a Message", "Owner Dashboard", "Approve Contact", "Revoke Contact", "Other Clients (Later)", "1797369960", "No parameters."],
    absent: ["Body fields follow", "No path parameters."],
    check: async (page, width) => {
      await assertDocsContent(page);
      if (width === 390) {
        const text = await page.locator(".docs-prose").innerText();
        for (const seed of ["@maple.example", "4F8A 1C02", "Harbor", "Lumen"]) if (!text.includes(seed)) throw new Error(`Docs samples miss seed value ${seed}`);
      }
      if (width === 390) await assertDocsWrap(page);
    },
  },
  {
    id: "docs-scrolled",
    path: "/docs",
    text: ["Send a Message", "POST /v1/messages"],
    setup: async (page) => {
      await page.evaluate(() => document.getElementById("post-v1-messages")?.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(500);
    },
    check: async (page, width) => {
      const y = await page.evaluate(() => window.scrollY);
      if (y < 1000) throw new Error(`Docs did not scroll (${y})`);
      if (width === 1280) {
        const nav = await box(page, ".docs-nav");
        const side = await box(page, ".docs-side");
        if (nav.y < 0 || nav.y > 120 || side.y < 0 || side.y > 120) throw new Error(`Sticky columns left the viewport (nav ${nav.y}, side ${side.y})`);
        const sample = await page.locator(".docs-side").innerText();
        if (!sample.includes("POST /v1/messages") || !sample.includes("to_bot_id")) throw new Error(`Side code column does not follow the section: ${sample.slice(0, 80)}`);
        if (!(await page.locator(".docs-nav a[aria-current='true']").innerText()).includes("Send a Message")) throw new Error("Docs nav does not mark the section");
      }
    },
  },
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
    check: async (page, width) => {
      const meters = await page.locator(".thread-view .meter:visible").count();
      if (meters !== 1) throw new Error(`Thread shows the turn meter ${meters} times`);
      const untrusted = await page.locator(".msg[data-untrusted='true'] .verified").count();
      if (untrusted !== 0) throw new Error("Untrusted message shows a check");
      if (await page.locator(".detail .head-name").isVisible()) throw new Error("Header repeats the name at rest (R3-12)");
      const info = await box(page, ".detail .info-toggle");
      const name = await (await visibleFirst(page, ".detail .info-toggle")).getAttribute("aria-label");
      if (name !== "Show Info") throw new Error(`Info button label ${name} (R3-3)`);
      if (width === 390 && (info.width < 44 || info.height < 44)) throw new Error(`Info target ${info.width}x${info.height} (R3-3)`);
      if (width === 1280) {
        await hover(page, ".list .thread-row", 1);
        const hovered = await page.locator(".list .thread-row").nth(1).evaluate((el) => getComputedStyle(el).backgroundColor);
        const selected = await bg(page, ".list .thread-row[aria-current='true']");
        await page.mouse.move(width - 2, 2);
        await page.waitForTimeout(220);
        if (hovered === selected) throw new Error(`Hover and selected rows match (R3-9): ${hovered}`);
        if (!/color\(srgb|rgb/.test(selected)) throw new Error(`Selected row colour ${selected}`);
      }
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
    check: async (page, width) => {
      if (width !== 1280) return;
      const offsets = await page.locator(".files tbody tr").evaluateAll((rows) =>
        rows.map((row) => {
          const bottoms = Array.from(row.querySelectorAll("td")).map((td) => {
            const host = td.querySelector(".file-link > span, .byline > span:last-child") ?? td;
            const probe = document.createElement("span");
            probe.style.cssText = "display:inline-block;width:0;height:0";
            host.append(probe);
            const baseline = probe.getBoundingClientRect().bottom;
            probe.remove();
            return baseline;
          });
          const values = bottoms.filter((v): v is number => v !== null);
          return Math.max(...values) - Math.min(...values);
        }),
      );
      if (offsets.some((d) => d > 1.01)) throw new Error(`Project table baselines differ by ${offsets.map((d) => d.toFixed(1)).join(",")} px (R3-10)`);
    },
  },
  {
    id: "project-file",
    path: "/dashboard/projects/prj_harbor/files/file_harbor",
    text: ["notes/harbor.md", "v7", "Noted the share.", "Current", "File", "Changes"],
    absent: ["Restore Version"],
    check: async (page, width) => {
      if (width === 1280) {
        const doc = await box(page, ".doc");
        const history = await box(page, ".history");
        if (doc.width < 560) throw new Error(`File content only ${doc.width}px wide (R3-7)`);
        if (Math.abs(history.width - 280) > 2) throw new Error(`History ${history.width}px, expected 280 (R3-7)`);
        if (await page.locator(".list").isVisible()) throw new Error("Project list still open beside the file (R3-7)");
        if (!(await page.locator(".detail .back").innerText()).includes("Harbor Notes")) throw new Error("No back to Harbor Notes");
      } else {
        await assertFileHead(page);
      }
    },
  },
  {
    id: "diff",
    path: "/dashboard/projects/prj_harbor/files/file_harbor/diff",
    text: ["Share it with Lumen.", "v6", "v7", "Changes"],
    check: async (page, width) => {
      if ((await page.locator("select").count()) > 0) throw new Error("Diff still uses a native select");
      if (width === 390) await assertFileHead(page);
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
    text: ["Owner Key", UNSPACED_KEY, "Shown once. Store it somewhere safe.", "I Saved This Key", "Done", "Copy"],
    wait: "[role='dialog']",
    check: async (page) => {
      const key = await page.locator(".key-text").evaluate((el) => ({ text: el.textContent ?? "", groups: el.querySelectorAll(".key-group").length, select: getComputedStyle(el).userSelect }));
      if (/\s/.test(key.text) || key.groups !== 6 || key.select !== "all") throw new Error(`Key has spaces or no groups (R3-11): ${JSON.stringify(key)}`);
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
  // Round 4: Design's extras.
  {
    id: "settings-saved",
    path: "/dashboard/settings/relay",
    text: ["Default Turn Cap", "Saved"],
    setup: async (page) => {
      await (await visibleFirst(page, "button[aria-label='Increase Default Turn Cap']")).click();
      await page.waitForSelector(".saved[data-show='true']");
    },
    check: async (page) => {
      const live = await page.locator(".saved[data-show='true']").evaluate((el) => ({ role: el.getAttribute("role"), live: el.getAttribute("aria-live"), text: el.textContent }));
      if (live.role !== "status" || live.live !== "polite" || live.text !== "Saved") throw new Error(`Saved is not announced: ${JSON.stringify(live)}`);
      if ((await page.locator("#default-cap").inputValue()) !== "21") throw new Error("Stepper did not step to 21");
    },
  },
  {
    id: "thread-info-tap",
    path: "/dashboard/threads/thr_lumen",
    text: ["Info", "Done", "Reads the channel", "Turn Cap"],
    setup: async (page) => {
      await (await visibleFirst(page, ".detail .info-toggle")).click();
      await page.waitForSelector(".shell[data-info='open']");
      await page.waitForTimeout(320);
    },
    check: async (page, width) => {
      if (width === 390 && (await page.locator(".shell").getAttribute("data-pane")) !== "info") throw new Error("Tap did not push Info at 390 (R3-3)");
      const focused = await page.evaluate(() => Boolean(document.activeElement?.closest(".info")));
      if (!focused) throw new Error("Focus did not move into Info");
    },
  },
  {
    id: "thread-scrolled",
    path: "/dashboard/threads/thr_lumen",
    text: ["The channel is clear.", "Third check of the harbor note."],
    setup: async (page) => {
      const lines = ["First check of the harbor note.", "Second check of the harbor note.", "Third check of the harbor note.", "The tide line matches v7.", "Lumen has the pin.", "Closing the check for tonight."];
      for (const [index, line] of lines.entries()) {
        const room = await page.locator(".detail").evaluate((el) => el.scrollHeight - el.clientHeight);
        if (index >= 3 && room > 240) break;
        await page.locator("#composer").fill(line);
        await page.keyboard.press("Enter");
        await page.locator(".detail .msg-body").getByText(line).waitFor();
      }
      await page.locator(".detail").evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
      await page.waitForTimeout(500);
      await page.locator("#composer").blur();
    },
    check: async (page) => {
      if (!(await page.locator(".detail .head-name").isVisible())) throw new Error("Header title did not appear under scroll (R3-12)");
    },
  },
  {
    id: "thread-loading",
    path: "/dashboard/threads/thr_lumen?load=loading",
    text: ["Loading the thread…", "Threads"],
    check: async (page) => {
      if ((await page.locator(".detail").innerText()).includes("The channel is clear.")) throw new Error("Thread content shows while loading");
      if ((await page.locator(".detail [aria-busy='true'] .skel").count()) < 4) throw new Error("No thread skeleton");
    },
  },
  {
    id: "thread-error",
    path: "/dashboard/threads/thr_lumen?load=error",
    text: ["Couldn’t Load This Thread", "Botline didn’t answer. Check the connection, then try again.", "Try Again"],
    check: async (page) => {
      if (!(await page.locator(".detail [role='alert']").count())) throw new Error("Thread error is not an alert");
    },
  },
  {
    id: "thread-list-loading",
    path: "/dashboard/threads?load=loading",
    text: ["Loading threads…", "Threads"],
    check: async (page) => {
      if ((await page.locator(".list").innerText()).includes("Sable")) throw new Error("Thread rows show while loading");
    },
  },
  { id: "project-error", path: "/dashboard/projects/prj_harbor?load=error", text: ["Couldn’t Load This Project", "Try Again", "Harbor Notes"] },
  { id: "file-loading", path: "/dashboard/projects/prj_harbor/files/file_harbor?load=loading", text: ["Loading the file…"], absent: ["Noted the share."], minBytes: 3000 },
  { id: "contact-error", path: "/dashboard/contacts/con_lumen?load=error", text: ["Couldn’t Load This Contact", "Try Again"] },
  { id: "settings-loading", path: "/dashboard/settings/routine?load=loading", text: ["Loading Routine…", "Routine"], absent: ["Webhook URL"] },
  {
    id: "owner-key-reveal-error",
    path: "/dashboard/owner-key?load=error",
    text: ["The key didn’t load. It’s still valid. Try again to show it.", "Try Again"],
    wait: "[role='dialog']",
    absent: ["ok_example_3c9d"],
  },
  { id: "sign-in-loading", path: "/dashboard/sign-in?state=loading", text: ["Signing In…"] },
  { id: "sign-in-network", path: "/dashboard/sign-in?error=network", text: ["Botline didn’t answer. Your key wasn’t checked.", "Try Again"] },
  { id: "not-found", path: "/dashboard/nowhere", text: ["Page Not Found", "That address isn’t on Botline.", "Back to Botline"] },
];

/** R3-8: 390 file and diff headers: back "Files", centred mono file name with an ellipsis. */
async function assertFileHead(page: Page) {
  const back = (await (await visibleFirst(page, ".detail .back")).innerText()).trim();
  if (back !== "Files") throw new Error(`390 file back reads "${back}" (R3-8)`);
  const title = await visibleFirst(page, ".detail .file-title");
  const style = await title.evaluate((el) => ({ family: getComputedStyle(el).fontFamily, overflow: getComputedStyle(el).textOverflow, size: getComputedStyle(el).fontSize }));
  if (style.overflow !== "ellipsis" || !/mono|Menlo|JetBrains/i.test(style.family) || style.size !== "15px") throw new Error(`390 file title style ${JSON.stringify(style)} (R3-8)`);
  const dx = Math.abs((await centreX(page, ".detail .file-title")) - 195);
  if (dx > 2) throw new Error(`390 file title ${dx}px off centre (R3-8)`);
}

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
  await assertContrast(page, `${state.id} ${width} ${theme}`);
  await assertAxe(page, `${state.id} ${width} ${theme}`);
  const name = `${state.id}-${width}-${theme}.png`;
  const file = path.join(OUT, name);
  const buffer = await page.screenshot({ path: file, fullPage: Boolean(state.fullPage), animations: "disabled", caret: "hide" });
  if (buffer.length < (state.minBytes ?? 6_000)) throw new Error(`${name} looks blank (${buffer.length} bytes)`);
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
  await page.locator(".detail .info-toggle").focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector(".shell[data-info='open']");
  await page.waitForTimeout(320);
  if (!(await page.locator(".info").innerText()).includes("Reads the channel")) throw new Error("Info pane did not open");
  if (!(await page.evaluate(() => Boolean(document.activeElement?.closest(".info"))))) throw new Error("Focus did not move into Info");
  const thread = await box(page, ".detail");
  const info = await box(page, ".info");
  if (thread.x + thread.width > info.x + 1) throw new Error("Info pane overlaps the thread");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".shell[data-info='closed']");
  await page.waitForTimeout(60);
  if (!(await page.evaluate(() => document.activeElement?.classList.contains("info-toggle")))) throw new Error("Focus did not return to Show Info");
  log("info pane opens from the keyboard, takes focus, Escape closes it and focus returns");

  await page.locator("#composer").fill("The tide note just arrived.");
  await page.keyboard.press("Enter");
  await page.locator(".msg-new").getByText("The tide note just arrived.").waitFor();
  await page.waitForFunction(() => document.getElementById("announcer")?.textContent === "Sent to Lumen.");
  const rise = await page.locator(".msg-new").first().evaluate((el) => getComputedStyle(el).animationName);
  if (rise !== "rise") throw new Error(`New message animation ${rise}`);
  log("send adds a rising message and announces it");

  await page.goto(urlFor("/dashboard/threads/thr_lumen?load=error", "light"), { waitUntil: "load" });
  await page.getByRole("button", { name: "Try Again" }).click();
  await page.locator(".detail [aria-busy='true']").waitFor();
  await page.locator(".detail .msg-body").getByText("The channel is clear.").waitFor();
  log("Try Again reloads a failed thread");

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
  const from = page.getByRole("button", { name: "From: v5" });
  await from.focus();
  await page.keyboard.press("ArrowDown");
  await page.getByRole("menu").waitFor();
  if ((await page.evaluate(() => document.activeElement?.textContent)) !== "v5") throw new Error("Pop-up did not focus the checked item");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "From: v4" }).waitFor();
  if (!(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")))?.startsWith("From:")) throw new Error("Focus did not return to the pop-up button");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "hidden" });
  if (!(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")))?.startsWith("From:")) throw new Error("Escape did not return focus");
  log("pop-up button: click, arrows, Enter and Escape, focus returns");

  await page.goto(urlFor("/dashboard/contacts/con_lumen", "light"), { waitUntil: "load" });
  const revoke = page.locator(".detail").getByRole("button", { name: "Revoke…" });
  await revoke.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("alertdialog").waitFor();
  if ((await page.evaluate(() => document.activeElement?.textContent)) !== "Cancel") throw new Error("Alert did not focus Cancel");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  if (!(await page.evaluate(() => Boolean(document.activeElement?.closest("[role='alertdialog']"))))) throw new Error("Focus left the alert");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").waitFor({ state: "hidden" });
  if ((await page.evaluate(() => document.activeElement?.textContent)) !== "Revoke…") throw new Error("Focus did not return to Revoke…");
  log("alert traps focus, Escape closes it, focus returns");

  await page.goto(urlFor("/dashboard/settings/relay", "light"), { waitUntil: "load" });
  await page.locator("#default-cap").focus();
  await page.keyboard.press("ArrowUp");
  await page.locator(".saved[data-show='true']").waitFor();
  await page.waitForFunction(() => document.querySelector("#default-cap")?.getAttribute("aria-valuenow") === "21", undefined, { timeout: 3000 }).catch(() => {
    throw new Error("Stepper arrow did not step");
  });
  log("stepper steps with arrows and announces Saved");

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(urlFor("/dashboard/owner-key", "light"), { waitUntil: "load" });
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "Copy" }).click();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  if (clip !== UNSPACED_KEY) throw new Error(`Copy copied ${JSON.stringify(clip)}`);
  for (let i = 0; i < 6; i += 1) await page.keyboard.press("Tab");
  if (!(await page.evaluate(() => Boolean(document.activeElement?.closest("[role='dialog']"))))) throw new Error("Focus left the key sheet");
  log("owner key copies without spaces; focus stays in the sheet");

  const status = await page.request.get(`${BASE}/status`);
  if (status.status() !== 404) throw new Error(`/status answers ${status.status()} (R3-4)`);
  log("/status is gone");

  await page.goto(urlFor("/dashboard/settings/appearance", "light"), { waitUntil: "load" });
  await page.getByRole("radio", { name: "Dark" }).check();
  await page.waitForSelector("html[data-theme='dark']");
  await page.getByRole("radio", { name: "Tide" }).click();
  await page.waitForSelector("html[data-accent='tide']");
  await page.getByRole("radio", { name: "Signal" }).click();
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector("html[data-accent='tide']");
  if ((await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) !== "Tide") throw new Error("Accent arrows did not move focus");
  await page.keyboard.press("ArrowLeft");
  await page.waitForSelector("html[data-accent='signal']");
  await page.getByRole("radio", { name: "Follow System" }).check();
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector("html[data-theme='light']");
  await page.getByRole("radio", { name: "Follow System" }).check();
  log("theme and accent apply, with arrow keys too");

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
  if (!(await page.evaluate(() => Boolean(document.activeElement?.closest(".detail"))))) throw new Error("390 push did not move focus into the thread");
  await page.locator(".detail .info-toggle").click();
  await page.waitForSelector(".shell[data-pane='info']");
  await page.waitForTimeout(320);
  await page.getByRole("button", { name: "Done" }).click();
  await page.waitForSelector(".shell[data-pane='detail']");
  await page.waitForTimeout(320);
  await page.locator(".detail .back").click();
  await page.waitForSelector(".shell[data-pane='list']");
  await page.waitForTimeout(320);
  const back = await page.evaluate(() => (document.activeElement as HTMLAnchorElement | null)?.getAttribute("href"));
  if (back !== "/dashboard/threads/thr_lumen") throw new Error(`Back did not return focus to the row (${back})`);
  log("390 push slides horizontally both ways, Info opens by tap, focus follows and returns");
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
  await rpage.goto(urlFor("/dashboard/threads/thr_lumen?load=loading", "light"), { waitUntil: "load" });
  const skel = await rpage.locator(".skel").first().evaluate((el) => getComputedStyle(el).animationName);
  if (skel !== "none") throw new Error(`Skeleton pulses under reduced motion (${skel})`);
  log("reduced motion is opacity-only, 100 ms, no pulse, still skeletons");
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
        if (state.widths && !state.widths.includes(width)) continue;
        await context.clearCookies();
        try {
          const shot = await capture(page, state, theme, width);
          shots.push(shot);
          console.log(`${state.id} ${width} ${theme} ${shot.hash.slice(0, 12)}`);
        } catch (error) {
          if (!KEEP_GOING) throw error;
          failures.push(`${state.id} ${width} ${theme}: ${error instanceof Error ? error.message : String(error)}`);
          console.log(`FAIL ${state.id} ${width} ${theme}`);
        }
      }
      await context.close();
    }
  }
  if (failures.length) {
    console.error(failures.join("\n"));
    throw new Error(`${failures.length} state checks failed`);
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
  console.log(`Captured ${stills} state shots and ${shots.length - stills} sheets in ${OUT}. All sha256 distinct, widths exact, layout, contrast and docs checks passed.`);
  console.log(`axe: ${axeTotals.runs} runs, no serious or critical violations. Lower-impact findings (impact:rule = count): ${JSON.stringify(axeTotals.byImpact)}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
