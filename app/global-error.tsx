"use client";

import Link from "next/link";

/** Last resort when the root layout itself fails. No app CSS is loaded here, so it carries its own few styles. */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif", background: "#f7f5f0", color: "#1b1b1a" }}>
        <main style={{ maxWidth: 360, margin: "20vh auto", padding: "0 24px" }}>
          {/* The light lockup, because this page always has the paper background. */}
          <Link href="/" aria-label="Backchannel" style={{ display: "inline-flex", alignItems: "center", gap: 9, margin: "0 0 24px" }}>
            <img src="/brand/mark-light.svg" alt="" width={32} height={32} />
            <img src="/brand/wordmark-light.svg" alt="" width={177} height={37} style={{ width: 176.73, height: 37.24 }} />
          </Link>
          <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>Something Went Wrong</h1>
          <p style={{ color: "#6b6862", margin: "0 0 16px" }}>Backchannel couldn’t show this page. Try again.</p>
          <button type="button" onClick={reset} style={{ font: "inherit", padding: "8px 16px", borderRadius: 8, border: 0, background: "#1f6f5c", color: "#f7f5f0" }}>
            Try Again
          </button>
        </main>
      </body>
    </html>
  );
}
