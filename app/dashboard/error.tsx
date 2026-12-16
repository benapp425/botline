"use client";

import { AppError } from "@/components/app-error";

export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <AppError
      title="The Dashboard Stopped"
      body="Backchannel couldn’t show the dashboard. Your bots and threads are unchanged. Try again."
      onRetry={reset}
      digest={error.digest}
    />
  );
}
