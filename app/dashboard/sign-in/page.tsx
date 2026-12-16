import { redirect } from "next/navigation";
import { SignInScreen, type SignInState } from "@/components/sign-in-screen";
import { readOwnerSession } from "@/ui/auth/session";
import { DEMO } from "@/ui/mode";

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Owner-key sign-in. Signed in already: on to the dashboard.
 * Demo previews: ?error=1 (wrong key), ?error=network (no answer), ?state=loading (key being checked).
 */
export default async function SignInPage({ searchParams }: Props) {
  const query = await searchParams;
  if (!DEMO && (await readOwnerSession())) redirect("/dashboard");
  const state: SignInState = !DEMO
    ? "idle"
    : query.error === "network"
      ? "network"
      : query.error === "1"
        ? "invalid"
        : query.state === "loading"
          ? "pending"
          : "idle";
  return <SignInScreen initialState={state} />;
}
