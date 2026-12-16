"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { DashboardSession } from "@/lib/contract";

const SessionContext = createContext<DashboardSession | null>(null);

export function SessionProvider({ session, children }: { session: DashboardSession; children: ReactNode }) {
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useSession(): DashboardSession {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Missing owner session");
  return session;
}
