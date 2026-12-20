"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { parseDash } from "@/components/dashboard/route";
import { DashboardBoundary } from "@/components/dashboard/boundary";
import { DashboardClient } from "@/components/dashboard/shell";
import { isLoadStatus } from "@/ui/data/load";
import type { EmptySection } from "@/ui/mock/store";
import { DEMO } from "@/ui/mode";

/**
 * Lives in the dashboard layout so the shell persists across navigations.
 * That keeps panes mounted for the 390 push and the side pane slide, and
 * keeps loaded data while the owner moves between sections.
 *
 * Preview query flags (`empty`, `load`) and the first-run key reveal at
 * /dashboard/owner-key exist only in demo builds. In production the reveal
 * appears after Rotate, with the real key.
 */
export function DashboardRoot({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams();
  if (pathname.startsWith("/dashboard/sign-in")) return children;
  const reveal = DEMO && pathname === "/dashboard/owner-key";
  const path = reveal
    ? ["settings", "owner-key"]
    : pathname
        .replace(/^\/dashboard\/?/, "")
        .split("/")
        .filter(Boolean)
        .map((part) => decodeURIComponent(part));
  if (!parseDash(path)) return children;
  const head = path[0];
  const empty: EmptySection =
    DEMO && search.has("empty") && (head === "threads" || head === "projects" || head === "contacts") ? head : null;
  const revoke = search.get("revoke");
  const info = search.has("info") && head === "threads" && path.length === 2;
  /* ?files opens the thread's Files panel; ?files=<file id> opens that file in it. */
  const scratchpad = search.has("scratchpad") && head === "threads" && path.length === 2;
  const files = search.has("files") && head === "threads" && path.length === 2 ? (search.get("files") ?? "") : null;
  const loadParam = search.get("load");
  const load = DEMO && isLoadStatus(loadParam) ? loadParam : "ready";
  return (
    <>
      {children}
      <DashboardBoundary>
        <DashboardClient path={path} empty={empty} revoke={revoke} info={info} files={files} scratchpad={scratchpad} overlay={reveal ? "owner-key" : null} load={load} />
      </DashboardBoundary>
    </>
  );
}
