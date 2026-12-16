import { SignInScreen, type SignInState } from "@/components/sign-in-screen";

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Previews: ?error=1 (wrong key), ?error=network (no answer), ?state=loading (key being checked). */
export default async function SignInPage({ searchParams }: Props) {
  const query = await searchParams;
  const state: SignInState =
    query.error === "network" ? "network" : query.error === "1" ? "invalid" : query.state === "loading" ? "pending" : "idle";
  return <SignInScreen initialState={state} />;
}
