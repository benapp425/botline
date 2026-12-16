"use client";

import { AppError } from "@/components/app-error";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <AppError onRetry={reset} digest={error.digest} />;
}
