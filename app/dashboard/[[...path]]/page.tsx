import { notFound, redirect } from "next/navigation";
import { DashboardClient } from "@/components/dashboard/shell";
import { parseDash } from "@/components/dashboard/route";
import { readOwnerSession } from "@/ui/auth/session";
import type { EmptySection } from "@/ui/mock/store";

type Props = {
  params: Promise<{ path?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function DashboardPage({ params, searchParams }: Props) {
  const { path = [] } = await params;
  const query = await searchParams;
  if (!(await readOwnerSession())) redirect("/dashboard/sign-in");
  if (!parseDash(path)) notFound();
  const head = path[0];
  const flag = typeof query.empty === "string";
  const empty: EmptySection = flag && (head === "threads" || head === "projects" || head === "contacts") ? head : null;
  const revoke = typeof query.revoke === "string" ? query.revoke : null;
  return <DashboardClient path={path} empty={empty} revoke={revoke} />;
}
