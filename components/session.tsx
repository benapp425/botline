"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { OwnerSession } from "@/ui/auth/session";

const SessionContext = createContext<OwnerSession | null>(null);

export function SessionProvider({ session, children }: { session: OwnerSession; children: ReactNode }) {
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useSession(): OwnerSession {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Missing owner session");
  return session;
}
