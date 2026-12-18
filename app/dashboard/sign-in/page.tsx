import { redirect } from "next/navigation";
import { SignInScreen, type SignInState } from "@/components/sign-in-screen";
import { readOwnerSession } from "@/ui/auth/session";
import { DEMO } from "@/ui/mode";

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function safeNextPath(raw: string | string[] | undefined): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return undefined;
  if (value.startsWith("//") || value.includes("\\")) return undefined;
  if (value === "/dashboard" || value.startsWith("/dashboard/") || value.startsWith("/oauth/authorize")) {
    return value;
  }
  return undefined;
}

/**
 * Owner-key sign-in. Signed in already: on to the dashboard (or safe `next` path).
 * Demo previews: ?error=1 (wrong key), ?error=network (no answer), ?state=loading (key being checked).
 */
export default async function SignInPage({ searchParams }: Props) {
  const query = await searchParams;
  const nextPath = safeNextPath(query.next);
  if (!DEMO && (await readOwnerSession())) redirect(nextPath ?? "/dashboard");
  const state: SignInState = !DEMO
    ? "idle"
    : query.error === "network"
      ? "network"
      : query.error === "1"
        ? "invalid"
        : query.state === "loading"
          ? "pending"
          : "idle";
  return <SignInScreen initialState={state} nextPath={nextPath} />;
}
