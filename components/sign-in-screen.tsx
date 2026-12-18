"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Wordmark } from "@/components/wordmark";
import { isExampleOwnerKey } from "@/ui/mock/owner-key";
import { DEMO } from "@/ui/mode";

/** A wrong example value for the error preview. Masked in the field. */
const WRONG_EXAMPLE = "ok_example_wrong";

/** How long the demo key check takes. */
const CHECK_MS = 500;

export type SignInState = "idle" | "invalid" | "network" | "pending" | "limited";

/**
 * Production: POST /api/dashboard/session/sign-in with the owner key. Core
 * sets the HttpOnly session cookie and the CSRF cookie; a full page load to
 * /dashboard then renders with that session. Demo builds check the example key.
 */
async function exchange(ownerKey: string): Promise<SignInState | "ok"> {
  try {
    const response = await fetch("/api/dashboard/session/sign-in", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ owner_key: ownerKey }),
      credentials: "same-origin",
      cache: "no-store",
    });
    if (response.ok) return "ok";
    if (response.status === 401 || response.status === 400) return "invalid";
    if (response.status === 429) return "limited";
    return "network";
  } catch {
    return "network";
  }
}

export function SignInScreen({ initialState = "idle", nextPath }: { initialState?: SignInState; nextPath?: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initialState === "idle" ? "" : WRONG_EXAMPLE);
  const [shown, setShown] = useState(false);
  const [state, setState] = useState<SignInState>(initialState);
  const timer = useRef<number | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  const invalid = state === "invalid";
  const pending = state === "pending";

  const submit = () => {
    if (pending) return;
    if (!DEMO) {
      const key = value.replace(/\s/g, "");
      if (!key) {
        setState("invalid");
        field.current?.focus();
        return;
      }
      setState("pending");
      void exchange(key).then((result) => {
        if (result === "ok") {
          window.location.assign(nextPath ?? "/dashboard");
          return;
        }
        setState(result);
        if (result === "invalid") field.current?.focus();
      });
      return;
    }
    setState("pending");
    timer.current = window.setTimeout(() => {
      if (isExampleOwnerKey(value)) {
        router.push(nextPath ?? "/dashboard");
        return;
      }
      setState("invalid");
      field.current?.focus();
    }, CHECK_MS);
  };

  return (
    <main className="auth-screen" id="content">
      <div className="auth-line" aria-hidden="true" />
      <form
        className="auth-form"
        noValidate
        aria-busy={pending || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Wordmark href="/" size="lg" />
        <span className="auth-station" aria-hidden="true" />
        <h1>Sign In</h1>
        <p className="auth-lede">Use the owner key from registration.</p>
        <div className="auth-field">
          <label htmlFor="owner-key">Owner Key</label>
          <div className="key-field" data-invalid={invalid ? "true" : undefined}>
            <input
              ref={field}
              id="owner-key"
              name="owner-key"
              type={shown ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              placeholder="ok_…"
              value={value}
              readOnly={pending}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? "owner-key-error" : undefined}
              onChange={(event) => {
                setValue(event.target.value);
                if (state === "invalid" || state === "network" || state === "limited") setState("idle");
              }}
            />
            <button type="button" className="text-btn" aria-pressed={shown} aria-controls="owner-key" onClick={() => setShown((current) => !current)}>
              {shown ? "Hide" : "Show"}
            </button>
          </div>
          {invalid ? (
            <p className="field-error" id="owner-key-error" role="alert">
              That key isn’t valid or was revoked.
            </p>
          ) : null}
        </div>
        {state === "limited" ? (
          <div className="auth-alert" role="alert">
            <p>Too many tries from this address. Wait a minute, then try again.</p>
          </div>
        ) : null}
        {state === "network" ? (
          <div className="auth-alert" role="alert">
            <p>Backchannel didn’t answer. Your key wasn’t checked.</p>
            <button type="button" className="text-btn text-btn-strong" onClick={submit}>
              Try Again
            </button>
          </div>
        ) : null}
        <button className="btn btn-primary btn-block" type="submit" disabled={pending} aria-disabled={pending || undefined}>
          {pending ? "Signing In…" : "Sign In"}
        </button>
        <p className="sr" role="status">
          {pending ? "Checking the key…" : ""}
        </p>
        <p className="auth-help">
          <Link href="/docs#owner-key">How to Revoke and Reissue a Key ↗</Link>
        </p>
      </form>
    </main>
  );
}
