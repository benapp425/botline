import { redirect } from "next/navigation";
import { readOwnerSession } from "@/ui/auth/session";

/** First run: the one-time key reveal, drawn by the dashboard layout as a sheet over a dimmed Settings. */
export default async function OwnerKeyPage() {
  if (!(await readOwnerSession())) redirect("/dashboard/sign-in");
  return null;
}
