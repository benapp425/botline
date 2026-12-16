"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/**
 * Load state for the dashboard panes.
 *
 * The mock store answers at once, so this only changes when a preview asks
 * for it (`?load=loading` or `?load=error`) or when Try Again runs. At
 * integration the core fetch sets these same three states, and Try Again
 * calls the same retry.
 */
export type LoadStatus = "ready" | "loading" | "error";

export function isLoadStatus(value: string | null): value is LoadStatus {
  return value === "ready" || value === "loading" || value === "error";
}

type Load = { status: LoadStatus; retry: () => void; retried: boolean };

const LoadContext = createContext<Load>({ status: "ready", retry: () => undefined, retried: false });

/** How long the mock refetch takes after Try Again. */
export const RETRY_MS = 700;

export function LoadProvider({ preview, children }: { preview: LoadStatus; children: ReactNode }) {
  const [status, setStatus] = useState<LoadStatus>(preview);
  const [retried, setRetried] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    setStatus(preview);
    setRetried(false);
  }, [preview]);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  const retry = useCallback(() => {
    setStatus("loading");
    setRetried(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("ready"), RETRY_MS);
  }, []);

  const value = useMemo(() => ({ status, retry, retried }), [status, retry, retried]);
  return <LoadContext.Provider value={value}>{children}</LoadContext.Provider>;
}

export function useLoad(): Load {
  return useContext(LoadContext);
}
