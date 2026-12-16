import type { DiffLine } from "@/lib/contract";
import { lineDiff, toSplitRows } from "@/ui/format";

function gutter(kind: DiffLine["kind"] | "empty") {
  if (kind === "add") return "+";
  if (kind === "del") return "−";
  return " ";
}

/**
 * Side-by-side when the pane is wide, unified when it is narrow (container query).
 * The header joins the two labels with an arrow; the thread Files panel passes
 * `joiner="to"` to read "v1 to v2".
 */
export function DiffView({
  before,
  after,
  fromLabel,
  toLabel,
  joiner = "→",
}: {
  before: string;
  after: string;
  fromLabel: string;
  toLabel: string;
  joiner?: string;
}) {
  const lines = lineDiff(before, after);
  const rows = toSplitRows(lines);
  const added = lines.filter((line) => line.kind === "add").length;
  const removed = lines.filter((line) => line.kind === "del").length;
  let oldNumber = 1;
  let newNumber = 1;
  const numbered = lines.map((line) => {
    const oldMark = line.kind === "add" ? "" : String(oldNumber);
    const newMark = line.kind === "del" ? "" : String(newNumber);
    if (line.kind !== "add") oldNumber += 1;
    if (line.kind !== "del") newNumber += 1;
    return { ...line, oldMark, newMark };
  });
  let leftNumber = 1;
  let rightNumber = 1;
  const split = rows.map((row) => {
    const leftMark = row.left.kind === "empty" || row.left.kind === "add" ? "" : String(leftNumber);
    const rightMark = row.right.kind === "empty" || row.right.kind === "del" ? "" : String(rightNumber);
    if (row.left.kind !== "empty" && row.left.kind !== "add") leftNumber += 1;
    if (row.right.kind !== "empty" && row.right.kind !== "del") rightNumber += 1;
    return { ...row, leftMark, rightMark };
  });
  return (
    <div className="diff">
      <div className="diff-card" data-file-ready="true">
        <div className="diff-stat">
          <span className="mono">
            {fromLabel} {joiner} {toLabel}
          </span>
          <span className="diff-counts mono">
            <span className="diff-plus">+{added}</span> <span className="diff-minus">−{removed}</span>
          </span>
        </div>
        <div className="diff-split">
          {(["left", "right"] as const).map((side) => (
            <div key={side} className="diff-col">
              <p className="diff-col-head mono">{side === "left" ? fromLabel : toLabel}</p>
              {split.map((row, index) => {
                const cell = row[side];
                const mark = side === "left" ? row.leftMark : row.rightMark;
                return (
                  <div key={`${side}-${index}`} className={`diff-line ${cell.kind === "empty" ? "empty" : cell.kind}`}>
                    <span className="gutter gutter-num">{mark}</span>
                    <span className="gutter">{gutter(cell.kind === "empty" ? "empty" : cell.kind)}</span>
                    <span className="diff-text">{cell.text || " "}</span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="diff-unified">
          {numbered.map((line, index) => (
            <div key={`u-${index}`} className={`diff-line ${line.kind === "context" ? "" : line.kind}`}>
              <span className="gutter gutter-num">{line.kind === "del" ? line.oldMark : line.newMark}</span>
              <span className="gutter">{gutter(line.kind)}</span>
              <span className="diff-text">{line.text || " "}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
