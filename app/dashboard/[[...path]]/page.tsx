import { notFound, redirect } from "next/navigation";
import { parseDash } from "@/components/dashboard/route";
import { readOwnerSession } from "@/ui/auth/session";

type Props = {
  params: Promise<{ path?: string[] }>;
};

/** The shell renders from the dashboard layout so it persists across routes. This page only guards. */
export default async function DashboardPage({ params }: Props) {
  const { path = [] } = await params;
  if (!(await readOwnerSession())) redirect("/dashboard/sign-in");
  if (!parseDash(path)) notFound();
  return null;
}
