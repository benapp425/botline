"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { parseDash } from "@/components/dashboard/route";
import { DashboardClient } from "@/components/dashboard/shell";
import type { EmptySection } from "@/ui/mock/store";

/**
 * Lives in the dashboard layout so the shell persists across navigations.
 * That keeps panes mounted for the 390 push and the info pane slide, and
 * keeps mock state while the owner moves between sections.
 */
export function DashboardRoot({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams();
  if (pathname.startsWith("/dashboard/sign-in")) return children;
  const reveal = pathname === "/dashboard/owner-key";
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
    search.has("empty") && (head === "threads" || head === "projects" || head === "contacts") ? head : null;
  const revoke = search.get("revoke");
  const info = search.has("info") && head === "threads" && path.length === 2;
  return (
    <>
      {children}
      <DashboardClient path={path} empty={empty} revoke={revoke} info={info} overlay={reveal ? "owner-key" : null} />
    </>
  );
}
