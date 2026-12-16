import { redirect } from "next/navigation";
import { readOwnerSession } from "@/ui/auth/session";
import { DEMO } from "@/ui/mode";

/**
 * Demo: the first-run key reveal, drawn by the dashboard layout as a sheet over a dimmed Settings.
 * Production never has a key to show here (core returns it once, at registration or rotation), so
 * this goes to Settings › Owner Key, where Rotate shows the new key once.
 */
export default async function OwnerKeyPage() {
  if (!(await readOwnerSession())) redirect("/dashboard/sign-in");
  if (!DEMO) redirect("/dashboard/settings/owner-key");
  return null;
}
