import Link from "next/link";
import { COPY } from "@/lib/contract";

export function SignInGate() {
  return (
    <main className="gate page-line" id="content">
      <div className="rail" aria-hidden="true" style={{ left: 0 }} />
      <p className="muted">Botline</p>
      <h1>Sign In</h1>
      <p>{COPY.signIn}</p>
      <p>
        <Link href="/">Back to Botline</Link>
      </p>
    </main>
  );
}
