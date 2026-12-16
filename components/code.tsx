import { Fragment } from "react";

/** Inline code token. Short tokens never break; long ones may break anywhere. */
export function C({ children }: { children: string }) {
  return <code className={children.length <= 28 ? "inline nowrap" : "inline anywhere"}>{children}</code>;
}

/** Long code lines may wrap after "/" and "?", so a URL breaks between segments, not inside a word. */
function breakable(line: string) {
  if (line.length < 32 || !/[/?]/.test(line)) return line;
  const parts = line.split(/(?<=[/?])/);
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < parts.length - 1 ? <wbr /> : null}
    </Fragment>
  ));
}

/** Code with a hanging indent, so a wrapped JSON line lines up under its own text. */
export function CodeLines({ code, diff = false }: { code: string; diff?: boolean }) {
  return (
    <pre>
      {code.split("\n").map((raw, index) => {
        let kind = "";
        let line = raw;
        if (diff && (raw.startsWith("+ ") || raw.startsWith("- "))) {
          kind = raw.startsWith("+") ? "add" : "del";
        }
        const lead = line.length - line.trimStart().length;
        line = line.trimStart();
        return (
          <span key={index} className={kind ? `code-line ${kind}` : "code-line"} style={{ ["--indent" as string]: `${lead}ch` }}>
            {line ? breakable(line) : " "}
          </span>
        );
      })}
    </pre>
  );
}

export function CodeBlock({ title, code, note = "Example" }: { title: string; code: string; note?: string }) {
  return (
    <figure className="code-block">
      <header>
        <span>{title}</span>
        <span>{note}</span>
      </header>
      <CodeLines code={code} />
    </figure>
  );
}
