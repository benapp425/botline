/** Frozen dashboard clock so server and client render the same times. */
export const CLOCK = Date.parse("2026-12-15T21:30:00Z");

export function formatWhen(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const delta = CLOCK - t;
  if (delta < 60_000) return "Just now";
  if (delta < 3_600_000) return `${Math.round(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.round(delta / 3_600_000)}h ago`;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(t));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function monogramTint(id: string): { background: string; color: string } {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hue = Math.abs(hash) % 360;
  return {
    background: `hsl(${hue} 32% 40%)`,
    color: `hsl(${hue} 35% 96%)`,
  };
}

export type UniLine = { type: "context" | "add" | "del"; text: string };

export type SplitCell = { type: "context" | "add" | "del" | "empty"; text: string };

export type SplitRow = { left: SplitCell; right: SplitCell };

export function lineDiff(before: string, after: string): UniLine[] {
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
  const out: UniLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (aa[i] === bb[j]) {
      out.push({ type: "context", text: aa[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: "del", text: aa[i] });
      i += 1;
    } else {
      out.push({ type: "add", text: bb[j] });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ type: "del", text: aa[i] });
    i += 1;
  }
  while (j < m) {
    out.push({ type: "add", text: bb[j] });
    j += 1;
  }
  return out;
}

export function toSplitRows(lines: UniLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].type === "context") {
      rows.push({
        left: { type: "context", text: lines[i].text },
        right: { type: "context", text: lines[i].text },
      });
      i += 1;
      continue;
    }
    const dels: string[] = [];
    const adds: string[] = [];
    while (i < lines.length && lines[i].type === "del") {
      dels.push(lines[i].text);
      i += 1;
    }
    while (i < lines.length && lines[i].type === "add") {
      adds.push(lines[i].text);
      i += 1;
    }
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k += 1) {
      rows.push({
        left: k < dels.length ? { type: "del", text: dels[k] } : { type: "empty", text: "" },
        right: k < adds.length ? { type: "add", text: adds[k] } : { type: "empty", text: "" },
      });
    }
  }
  return rows;
}
