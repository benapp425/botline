"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { EXAMPLE_OWNER_KEY } from "@/ui/mock/owner-key";

export function SignInScreen({ initialError = false }: { initialError?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const [error, setError] = useState(initialError);

  return (
    <main className="auth-screen" id="content">
      <form
        className="auth-card"
        onSubmit={(event) => {
          event.preventDefault();
          if (value === EXAMPLE_OWNER_KEY) {
            router.push("/dashboard");
            return;
          }
          setError(true);
        }}
      >
        <p className="wordmark">Botline</p>
        <h1>Sign In</h1>
        <div className="field">
          <label htmlFor="owner-key">Owner Key</label>
          <div className="key-field">
            <input
              id="owner-key"
              name="owner-key"
              type={shown ? "text" : "password"}
              autoComplete="off"
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            <button type="button" aria-pressed={shown} onClick={() => setShown((current) => !current)}>
              {shown ? "Hide" : "Show"}
            </button>
          </div>
        </div>
        {error ? <p role="alert">That key isn&apos;t valid or was revoked.</p> : null}
        <button className="btn-primary" type="submit">
          Sign In
        </button>
        <p className="muted">
          <Link href="/docs#revoke-and-reissue">Revoke and reissue</Link>
        </p>
      </form>
    </main>
  );
}
