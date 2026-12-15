"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Wordmark } from "@/components/wordmark";
import { isExampleOwnerKey } from "@/ui/mock/owner-key";

/** A wrong example value for the error preview. Masked in the field. */
const WRONG_EXAMPLE = "ok_example_wrong";

export function SignInScreen({ initialError = false }: { initialError?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(initialError ? WRONG_EXAMPLE : "");
  const [shown, setShown] = useState(false);
  const [error, setError] = useState(initialError);

  return (
    <main className="auth-screen" id="content">
      <div className="auth-line" aria-hidden="true" />
      <form
        className="auth-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (isExampleOwnerKey(value)) {
            router.push("/dashboard");
            return;
          }
          setError(true);
        }}
      >
        <Wordmark href="/" size="lg" />
        <span className="auth-station" aria-hidden="true" />
        <h1>Sign In</h1>
        <p className="auth-lede">Use the owner key from registration.</p>
        <div className="auth-field">
          <label htmlFor="owner-key">Owner Key</label>
          <div className="key-field" data-invalid={error ? "true" : undefined}>
            <input
              id="owner-key"
              name="owner-key"
              type={shown ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              placeholder="ok_…"
              value={value}
              aria-invalid={error || undefined}
              aria-describedby={error ? "owner-key-error" : undefined}
              onChange={(event) => {
                setValue(event.target.value);
                if (error) setError(false);
              }}
            />
            <button type="button" className="text-btn" aria-pressed={shown} aria-controls="owner-key" onClick={() => setShown((current) => !current)}>
              {shown ? "Hide" : "Show"}
            </button>
          </div>
          {error ? (
            <p className="field-error" id="owner-key-error" role="alert">
              That key isn’t valid or was revoked.
            </p>
          ) : null}
        </div>
        <button className="btn btn-primary btn-block" type="submit">
          Sign In
        </button>
        <p className="auth-help">
          <Link href="/docs#owner-key">How to Revoke and Reissue a Key ↗</Link>
        </p>
      </form>
    </main>
  );
}
