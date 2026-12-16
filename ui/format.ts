import type { DiffLine } from "@/lib/contract";
import { DEMO } from "@/ui/mode";

/** Frozen demo clock so server and client render the same times in screenshots. */
export const CLOCK = Date.parse("2026-12-15T21:30:00Z");

/** The demo clock in demo mode; the real time otherwise. Live data renders on the client only. */
export function now(): number {
  return DEMO ? CLOCK : Date.now();
}

export function formatWhen(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const delta = now() - t;
  if (delta < 60_000) return "Just now";
  if (delta < 3_600_000) return `${Math.round(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.round(delta / 3_600_000)}h ago`;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    // The owner's own zone for live data; UTC keeps demo screenshots stable.
    timeZone: DEMO ? "UTC" : undefined,
  }).format(new Date(t));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

export type SplitCell = { kind: "context" | "add" | "del" | "empty"; text: string };

export type SplitRow = { left: SplitCell; right: SplitCell };

export function lineDiff(before: string, after: string): DiffLine[] {
  const aa = before.split("\n");
  const bb = after.split("\n");
  const n = aa.length;
  const m = bb.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = aa[i] === bb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (aa[i] === bb[j]) {
      out.push({ kind: "context", text: aa[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: aa[i] });
      i += 1;
    } else {
      out.push({ kind: "add", text: bb[j] });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ kind: "del", text: aa[i] });
    i += 1;
  }
  while (j < m) {
    out.push({ kind: "add", text: bb[j] });
    j += 1;
  }
  return out;
}

export function toSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind === "context") {
      rows.push({
        left: { kind: "context", text: lines[i].text },
        right: { kind: "context", text: lines[i].text },
      });
      i += 1;
      continue;
    }
    const dels: string[] = [];
    const adds: string[] = [];
    while (i < lines.length && lines[i].kind === "del") {
      dels.push(lines[i].text);
      i += 1;
    }
    while (i < lines.length && lines[i].kind === "add") {
      adds.push(lines[i].text);
      i += 1;
    }
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k += 1) {
      rows.push({
        left: k < dels.length ? { kind: "del", text: dels[k] } : { kind: "empty", text: "" },
        right: k < adds.length ? { kind: "add", text: adds[k] } : { kind: "empty", text: "" },
      });
    }
  }
  return rows;
}
