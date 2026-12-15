import Link from "next/link";

export function SignInGate() {
  return (
    <main className="gate page-line" id="content">
      <div className="rail" aria-hidden="true" style={{ left: 0 }} />
      <p className="muted">Botline</p>
      <h1>Sign In</h1>
      <p>Botline uses your Grok Bot account. Platform sign-in is connected in core.</p>
      <p>
        <Link href="/">Back to Botline</Link>
      </p>
    </main>
  );
}
