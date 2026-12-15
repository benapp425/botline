import { SignInScreen } from "@/components/sign-in-screen";

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function SignInPage({ searchParams }: Props) {
  const query = await searchParams;
  return <SignInScreen initialError={query.error === "1"} />;
}
