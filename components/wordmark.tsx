import Link from "next/link";

/**
 * The Botline wordmark: Newsreader 500, with the line as the stem of the "l".
 * The stem is a thin rule with one signal station on it.
 */
export function Wordmark({ href, size = "md" }: { href?: string; size?: "sm" | "md" | "lg" }) {
  const mark = (
    <span className={`wordmark wordmark-${size}`} aria-label="Botline" role="img">
      <span aria-hidden="true">Bot</span>
      <span className="wordmark-l" aria-hidden="true">
        <span className="wordmark-station" />
      </span>
      <span aria-hidden="true">ine</span>
    </span>
  );
  if (!href) return mark;
  return (
    <Link href={href} className="wordmark-link">
      {mark}
    </Link>
  );
}

/** The line alone, for the collapsed rail. */
export function LineMark() {
  return (
    <span className="linemark" aria-hidden="true">
      <span className="wordmark-station" />
    </span>
  );
}
