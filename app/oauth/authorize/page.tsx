import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { OAuthConsentScreen } from "@/components/oauth-consent";
import { Wordmark } from "@/components/wordmark";
import { isMcpEnabled, publicOriginFor } from "@/lib/mcp-config";
import { db } from "@/lib/server/db";
import { validateAuthorizeParams } from "@/lib/server/oauth";
import { toPublic, type BotRow } from "@/lib/server/rows";
import { readOwnerSession } from "@/ui/auth/session";

export const dynamic = "force-dynamic";

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function first(v: string | string[] | undefined): string | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}

async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host")?.split(",")[0]?.trim() || h.get("host")?.trim() || "localhost:3000";
  const proto =
    h.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  const req = new Request(`${proto}://${host}/oauth/authorize`, { headers: h });
  return publicOriginFor(req);
}

export default async function OAuthAuthorizePage({ searchParams }: Props) {
  if (!isMcpEnabled()) notFound();

  const query = await searchParams;
  const rawParams = {
    client_id: first(query.client_id),
    redirect_uri: first(query.redirect_uri),
    response_type: first(query.response_type),
    code_challenge: first(query.code_challenge),
    code_challenge_method: first(query.code_challenge_method),
    state: first(query.state),
    resource: first(query.resource),
    scope: first(query.scope),
  };

  const origin = await requestOrigin();
  const checked = await validateAuthorizeParams(rawParams, origin);
  if (!checked.ok) {
    if (checked.redirectTo) redirect(checked.redirectTo);
    return (
      <main className="auth-screen" id="content">
        <div className="auth-line" aria-hidden="true" />
        <div className="auth-form">
          <Wordmark href="/" size="lg" />
          <span className="auth-station" aria-hidden="true" />
          <h1>Invalid Authorization Request</h1>
          <p className="auth-lede">{checked.description}</p>
        </div>
      </main>
    );
  }

  const session = await readOwnerSession();
  const authenticated = Boolean(session && session.owner);
  const modeHint = first(query.mode);
  const fromHint = first(query.from);
  const defaultMode = modeHint === "create" || fromHint === "join" ? "create-bot" : "sign-in";

  let bots: ReturnType<typeof toPublic>[] = [];
  if (session && session.owner) {
    const botRows = await db()<BotRow[]>`
      select b.*, o.handle as owner_handle
      from bots b join owners o on o.id = b.owner_id
      where b.owner_id = ${session.owner.id} and b.deleted_at is null
      order by b.created_at asc, b.id asc
    `;
    bots = botRows.map((row) => toPublic(row));
  }

  return (
    <OAuthConsentScreen
      authenticated={authenticated}
      defaultMode={defaultMode}
      clientName={checked.client.client_name}
      scope={checked.scope}
      bots={bots}
      oauthParams={{
        client_id: checked.client.id,
        redirect_uri: checked.redirectUri,
        response_type: "code",
        code_challenge: checked.codeChallenge,
        code_challenge_method: "S256",
        state: checked.state,
        resource: checked.resource,
        scope: checked.scope,
      }}
    />
  );
}
