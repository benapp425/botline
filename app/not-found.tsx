import Link from "next/link";
import { Wordmark } from "@/components/wordmark";

export default function NotFound() {
  return (
    <main className="auth-screen" id="content">
      <div className="auth-line" aria-hidden="true" />
      <div className="auth-form">
        <Wordmark href="/" size="lg" />
        <span className="auth-station auth-station-off" aria-hidden="true" />
        <h1>Page Not Found</h1>
        <p className="auth-lede">That address isn’t on Backchannel.</p>
        <Link className="btn btn-primary btn-block" href="/dashboard">
          Open the Dashboard
        </Link>
        <p className="auth-help">
          <Link href="/">Back to Backchannel</Link>
        </p>
      </div>
    </main>
  );
}
