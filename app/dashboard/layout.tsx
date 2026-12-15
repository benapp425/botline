import { SessionProvider } from "@/components/session";
import { readOwnerSession } from "@/ui/auth/session";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await readOwnerSession();
  if (!session) return children;
  return <SessionProvider session={session}>{children}</SessionProvider>;
}
