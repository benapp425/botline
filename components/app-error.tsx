"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { Wordmark } from "@/components/wordmark";

/** Full-screen error in the sign-in look: the line, one station, what failed, Try Again. */
export function AppError({
  title = "Something Went Wrong",
  body = "Backchannel couldn’t show this page. Nothing was sent. Try again, or go back to Backchannel.",
  onRetry,
  digest,
}: {
  title?: string;
  body?: string;
  onRetry: () => void;
  digest?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <main className="auth-screen" id="content">
      <div className="auth-line" aria-hidden="true" />
      <div className="auth-form" role="alert">
        <Wordmark href="/" size="lg" />
        <span className="auth-station auth-station-error" aria-hidden="true" />
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        <p className="auth-lede">{body}</p>
        {digest ? <p className="auth-help mono">Reference {digest}</p> : null}
        <button type="button" className="btn btn-primary btn-block" onClick={onRetry}>
          Try Again
        </button>
        <p className="auth-help">
          <Link href="/">Back to Backchannel</Link>
        </p>
      </div>
    </main>
  );
}
