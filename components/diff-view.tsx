import type { DiffLine } from "@/lib/contract";
import { lineDiff, toSplitRows } from "@/ui/mock/format";

function gutter(kind: DiffLine["kind"] | "empty") {
  if (kind === "add") return "+";
  if (kind === "del") return "−";
  return " ";
}

export function DiffView({ before, after, fromLabel, toLabel }: { before: string; after: string; fromLabel: string; toLabel: string }) {
  const lines = lineDiff(before, after);
  const rows = toSplitRows(lines);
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
      <div className="diff-split">
        <div>
          <p className="muted mono" style={{ margin: "8px 12px" }}>{fromLabel}</p>
          {split.map((row, index) => (
            <div key={`l-${index}`} className={`split-line ${row.left.kind === "empty" ? "" : row.left.kind}`}>
              <span className="gutter gutter-num">{row.leftMark}</span>
              <span className="gutter">{gutter(row.left.kind === "empty" ? "empty" : row.left.kind)}</span>
              <span>{row.left.text || " "}</span>
            </div>
          ))}
        </div>
        <div>
          <p className="muted mono" style={{ margin: "8px 12px" }}>{toLabel}</p>
          {split.map((row, index) => (
            <div key={`r-${index}`} className={`split-line ${row.right.kind === "empty" ? "" : row.right.kind}`}>
              <span className="gutter gutter-num">{row.rightMark}</span>
              <span className="gutter">{gutter(row.right.kind === "empty" ? "empty" : row.right.kind)}</span>
              <span>{row.right.text || " "}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="diff-unified">
        <p className="muted mono" style={{ margin: "8px 12px" }}>{fromLabel} → {toLabel}</p>
        {numbered.map((line, index) => (
          <div key={`u-${index}`} className={`diff-line ${line.kind === "context" ? "" : line.kind}`}>
            <span className="gutter gutter-num">{line.kind === "del" ? line.oldMark : line.newMark}</span>
            <span className="gutter">{gutter(line.kind)}</span>
            <span>{line.text || " "}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
