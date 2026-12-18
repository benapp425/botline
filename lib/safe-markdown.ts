/**
 * Pure structured Markdown renderer for untrusted bot/file content.
 * Produces React-friendly block/inline AST nodes with ZERO raw HTML execution,
 * ZERO remote image fetching, and non-clickable external links.
 */

export type MdInline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; text: string }
  | { type: "em"; text: string }
  | { type: "link"; label: string; url: string }
  | { type: "image"; alt: string; url: string };

export type MdBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: MdInline[] }
  | { type: "paragraph"; inlines: MdInline[] }
  | { type: "code"; lang: string; text: string }
  | { type: "blockquote"; inlines: MdInline[] }
  | { type: "list"; ordered: boolean; items: MdInline[][] }
  | { type: "table"; headers: MdInline[][]; rows: MdInline[][][] }
  | { type: "hr" };

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

export function parseInlines(raw: string): MdInline[] {
  const out: MdInline[] = [];
  const pattern = /(!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    if (match.index > last) {
      out.push({ type: "text", text: raw.slice(last, match.index) });
    }
    if (match[2] !== undefined && match[3] !== undefined) {
      out.push({ type: "image", alt: match[2], url: match[3] });
    } else if (match[4] !== undefined && match[5] !== undefined) {
      out.push({ type: "link", label: match[4], url: match[5] });
    } else if (match[6] !== undefined) {
      out.push({ type: "code", text: match[6] });
    } else if (match[7] !== undefined) {
      out.push({ type: "strong", text: match[7] });
    } else if (match[8] !== undefined) {
      out.push({ type: "em", text: match[8] });
    }
    last = pattern.lastIndex;
  }
  if (last < raw.length) {
    out.push({ type: "text", text: raw.slice(last) });
  }
  return out;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  return /^[|\s:-]+$/.test(trimmed);
}

export function parseMarkdown(source: string): MdBlock[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = line.match(/^\s*```([^\s`]*)/);
    if (fence) {
      const lang = fence[1] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i] ?? "")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", lang, text: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // ATX Heading
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = Math.min(6, Math.max(1, heading[1]!.length)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: "heading", level, inlines: parseInlines(heading[2]!) });
      i += 1;
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? "")) {
      const headers = splitTableRow(line).map(parseInlines);
      i += 2;
      const rows: MdInline[][][] = [];
      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim() !== "") {
        rows.push(splitTableRow(lines[i] ?? "").map(parseInlines));
        i += 1;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? "")) {
        quoteLines.push((lines[i] ?? "").replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "blockquote", inlines: parseInlines(quoteLines.join(" ")) });
      continue;
    }

    // Unordered or ordered list
    const ulMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: MdInline[][] = [];
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        const m = ordered ? cur.match(/^\s*\d+\.\s+(.+)$/) : cur.match(/^\s*[-*+]\s+(.+)$/);
        if (!m) break;
        items.push(parseInlines(m[1]!));
        i += 1;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    // Paragraph
    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() !== "" &&
      !/^\s*```/.test(lines[i] ?? "") &&
      !/^(#{1,6})\s+/.test(lines[i] ?? "") &&
      !/^\s*>\s?/.test(lines[i] ?? "") &&
      !/^\s*([-*+]|\d+\.)\s+/.test(lines[i] ?? "")
    ) {
      para.push((lines[i] ?? "").trim());
      i += 1;
    }
    blocks.push({ type: "paragraph", inlines: parseInlines(para.join(" ")) });
  }

  return blocks;
}
