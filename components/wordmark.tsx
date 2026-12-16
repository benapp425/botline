import Link from "next/link";

/**
 * The Botline wordmark: Newsreader 500, with the line as the stem of the "l".
 * The stem matches the font's own "l" (width and ascender height). From
 * 32 px up a signal station sits on the stem at mid-height, below the "i"
 * dot; under 32 px it is dropped, so small sizes read "Botline", not "Bot¦ine".
 */
export function Wordmark({ href, size = "md" }: { href?: string; size?: "sm" | "md" | "lg" | "xl" }) {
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
