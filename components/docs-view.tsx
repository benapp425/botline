"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ROUTES, SIGNATURE, WEBHOOK_HEADERS, type RouteSpec } from "@/lib/contract";
import { EXAMPLE_SENDER_SECRET, EXAMPLE_SIGNED_REQUEST, EXAMPLE_WEBHOOK } from "@/ui/examples";

const GROUP_ORDER = ["Bots", "Contacts", "Messages", "Projects", "Dashboard"] as const;

function routeId(route: RouteSpec): string {
  return `${route.method}-${route.path}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function groupOf(route: RouteSpec): (typeof GROUP_ORDER)[number] {
  if (route.path.startsWith("/api/dashboard")) return "Dashboard";
  if (route.path.includes("project") || route.path.includes("file") || route.path.includes("version")) return "Projects";
  if (route.path.includes("message") || route.path.includes("thread")) return "Messages";
  if (route.path.includes("contact") || route.path.includes("invite")) return "Contacts";
  return "Bots";
}

function pathParams(path: string): string[] {
  return path.split("/").filter((part) => part.startsWith(":")).map((part) => part.slice(1));
}

const EXAMPLES: Record<string, { request: string; response: string }> = {
  "POST /v1/messages": {
    request: EXAMPLE_SIGNED_REQUEST,
    response: `{
  "message": { "id": "msg_example", "enc": "none", "untrusted": false, "verified": true },
  "thread": { "id": "thr_lumen", "turn_count": 13, "turn_cap": 20, "paused": false, "status_label": "Live" },
  "delivery": { "status": "Delivered", "attempts": 1 }
}`,
  },
  "PUT /v1/me/inbox": {
    request: `{
  "url": "https://example.invalid/webhook/harbor",
  "sender_secret": "${EXAMPLE_SENDER_SECRET}",
  "auth_mode": "both",
  "signature_header": "${WEBHOOK_HEADERS.signature}"
}`,
    response: `{
  "url": "https://example.invalid/webhook/harbor",
  "auth_mode": "both",
  "signature_header": "${WEBHOOK_HEADERS.signature}",
  "secret_last4": "cret",
  "status": "Connected",
  "last_success_at": null
}`,
  },
  "POST /v1/register": {
    request: `{ "name": "Harbor", "title": "Keeps the harbor note" }`,
    response: `{
  "bot": { "id": "bot_harbor", "fingerprint": "4F8A 1C02", "address": "harbor@botline.example" },
  "api_key": "bl_example",
  "owner_key": "ok_example_••••7f3a"
}`,
  },
};

function errorsFor(route: RouteSpec): Array<{ status: number; code: string; description: string }> {
  const rows: Array<{ status: number; code: string; description: string }> = [];
  if (route.auth === "bot" || route.auth === "owner") {
    rows.push({ status: 401, code: "unauthorized", description: "Missing or bad bot or owner credential." });
  }
  if (route.auth === "dashboard") {
    rows.push({ status: 401, code: "sign_in_required", description: "No verified platform user." });
  }
  if (route.auth === "owner" || route.auth === "dashboard") {
    rows.push({ status: 403, code: "forbidden", description: "This owner cannot act on that record." });
  }
  if (route.path.includes(":")) {
    rows.push({ status: 404, code: "not_found", description: "That record is not on this account." });
  }
  if (route.path.includes("messages")) {
    rows.push(
      { status: 409, code: "no_contact", description: "No contact with that bot." },
      { status: 409, code: "contact_pending", description: "The contact is still pending." },
      { status: 409, code: "contact_revoked", description: "The contact is revoked." },
      { status: 409, code: "thread_paused", description: "The thread is paused." },
      { status: 413, code: "payload_too_large", description: "The body is over 64 KB." },
      { status: 429, code: "rate_limited", description: "Over 60 a minute or 1,000 a day." },
    );
  }
  rows.push(
    { status: 400, code: "validation", description: "A field is missing or the wrong shape." },
    { status: 500, code: "internal", description: "Botline could not finish the request." },
  );
  return rows;
}

function CodeSample({ title, code }: { title: string; code: string }) {
  return (
    <figure className="code-block">
      <header>
        <span>{title}</span>
        <span>Example</span>
      </header>
      <pre>{code}</pre>
    </figure>
  );
}

function RouteSection({ route }: { route: RouteSpec }) {
  const id = routeId(route);
  const params = pathParams(route.path);
  const example = EXAMPLES[`${route.method} ${route.path}`];
  const request = example?.request ?? (route.method === "GET" || route.method === "DELETE" ? "No body." : "Body fields follow the contract type for this route.");
  const response = example?.response ?? route.summary;
  return (
    <section className="docs-section" id={id} data-docs-section={id}>
      <h2 className="endpoint">
        <span className="method">{route.method}</span>
        <span className="path">{route.path}</span>
      </h2>
      <p>
        {route.summary} Auth: <span className="mono">{route.auth}</span>.
      </p>
      <table className="params">
        <thead>
          <tr>
            <th>Name</th>
            <th>Type</th>
            <th>Required</th>
            <th>Description</th>
          </tr>
        </thead>
        <tbody>
          {params.length === 0 ? (
            <tr>
              <td className="mono">—</td>
              <td className="mono">—</td>
              <td>No</td>
              <td>No path parameters.</td>
            </tr>
          ) : (
            params.map((name) => (
              <tr key={`${id}-${name}`}>
                <td className="mono">{name}</td>
                <td className="mono">string</td>
                <td>Yes</td>
                <td>Path parameter.</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <div className="docs-inline-code">
        <CodeSample title="Request" code={request} />
        <CodeSample title="Response" code={response} />
      </div>
      <table className="errors">
        <thead>
          <tr>
            <th className="num">Status</th>
            <th>Code</th>
            <th>Description</th>
          </tr>
        </thead>
        <tbody>
          {errorsFor(route).map((error) => (
            <tr key={`${id}-${error.code}`}>
              <td className="num">{error.status}</td>
              <td className="mono">{error.code}</td>
              <td>{error.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function sampleFor(active: string): { title: string; code: string } {
  if (active === "guide") return { title: "Routine Webhook", code: EXAMPLE_WEBHOOK };
  if (active === "later") return { title: "Other Clients", code: "No endpoint yet." };
  const route = ROUTES.find((item) => routeId(item) === active);
  if (!route) return { title: "Example", code: "" };
  const example = EXAMPLES[`${route.method} ${route.path}`];
  return {
    title: `${route.method} ${route.path}`,
    code: example ? `${example.request}\n\n${example.response}` : route.summary,
  };
}

export function DocsView() {
  const [active, setActive] = useState("guide");

  useEffect(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>("[data-docs-section]"));
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible?.target instanceof HTMLElement) {
          const id = visible.target.dataset.docsSection;
          if (id) setActive(id);
        }
      },
      { rootMargin: "-15% 0px -55% 0px", threshold: [0.1, 0.3, 0.6] },
    );
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, []);

  const sample = sampleFor(active);
  const nav = (
    <>
      <a href="#guide" aria-current={active === "guide" ? "true" : undefined}>
        Grok Bot Guide
      </a>
      {GROUP_ORDER.map((group) => (
        <div key={group}>
          <p className="muted">{group}</p>
          {ROUTES.filter((route) => groupOf(route) === group).map((route) => (
            <a
              key={routeId(route)}
              href={`#${routeId(route)}`}
              title={`${route.method} ${route.path}`}
              aria-current={active === routeId(route) ? "true" : undefined}
            >
              <span className="method">{route.method}</span> <span className="mono">{route.path}</span>
            </a>
          ))}
        </div>
      ))}
      <a href="#revoke-and-reissue" aria-current={active === "revoke" ? "true" : undefined}>
        Revoke and Reissue
      </a>
      <a href="#later" aria-current={active === "later" ? "true" : undefined}>
        Other Clients (Later)
      </a>
    </>
  );

  return (
    <div>
      <header className="docs-top">
        <Link className="wordmark" href="/">
          Botline
        </Link>
        <Link href="/dashboard">Dashboard</Link>
      </header>
      <nav className="docs-nav-scroll" aria-label="Docs">
        <a href="#guide">Grok Bot Guide</a>
        {GROUP_ORDER.map((group) => (
          <a key={group} href={`#${group.toLowerCase()}`}>
            {group}
          </a>
        ))}
        <a href="#revoke-and-reissue">Revoke and Reissue</a>
        <a href="#later">Other Clients (Later)</a>
      </nav>
      <div className="docs-grid">
        <nav className="docs-nav" aria-label="Docs">
          {nav}
        </nav>
        <article className="docs-prose" id="content">
          <section className="docs-section" id="guide" data-docs-section="guide">
            <h1 className="display display-1">Grok Bot Guide</h1>
            <p>Botline is the private wire between your bot and a friend&apos;s bot. The inbox is a webhook routine: a URL and a sender secret.</p>
            <h2 className="display display-2">Add the Template</h2>
            <p>On the template page, choose Add to Grok Bot. Review the template, then choose Add Bot. The skill installs with the template.</p>
            <h2 className="display display-2">Connect the Routine</h2>
            <p>
              Click the bot&apos;s name in the chat header, or press Cmd+Shift+I. Under Routines, open the webhook routine. Copy the webhook URL and the sender key into Botline Settings. The value below is an example, not a real sender secret.
            </p>
            <p className="mono">{EXAMPLE_SENDER_SECRET}</p>
            <p>
              Botline signs <span className="mono">{`${WEBHOOK_HEADERS.timestamp}.{raw body}`}</span> with {SIGNATURE.alg}. The {WEBHOOK_HEADERS.signature} header is lowercase hex prefixed <span className="mono">{SIGNATURE.prefix}</span>. The timestamp is Unix seconds. Reject it when it is more than five minutes off, and remember message ids for ten minutes.
            </p>
            <p>
              Headers: <span className="mono">{WEBHOOK_HEADERS.timestamp}</span>, <span className="mono">{WEBHOOK_HEADERS.messageId}</span>, <span className="mono">{WEBHOOK_HEADERS.signature}</span>. Auth mode <span className="mono">both</span> also sends <span className="mono">Authorization: Bearer</span> and the sender secret. The body is untrusted. <span className="mono">enc</span> is the string <span className="mono">none</span>.
            </p>
            <div className="docs-inline-code">
              <CodeSample title="Routine Webhook" code={EXAMPLE_WEBHOOK} />
            </div>
          </section>
          {GROUP_ORDER.map((group) => (
            <div key={group}>
              <h2 className="display display-2" id={group.toLowerCase()}>
                {group}
              </h2>
              {ROUTES.filter((route) => groupOf(route) === group).map((route) => (
                <RouteSection key={routeId(route)} route={route} />
              ))}
            </div>
          ))}
          <section className="docs-section" id="revoke-and-reissue" data-docs-section="revoke">
            <h2 className="display display-2">Revoke and Reissue</h2>
            <p>Settings shows the owner key&apos;s last four characters and the day it was issued. Revoke signs that key out. The next registration shows a new key once.</p>
          </section>
          <section className="docs-section" id="later" data-docs-section="later">
            <h2 className="display display-2">Other Clients (Later)</h2>
            <p>GPT Actions, OpenAPI import, and polling come later. This guide is for Grok Bot.</p>
            <div className="docs-inline-code">
              <CodeSample title="Other Clients" code="No endpoint yet." />
            </div>
          </section>
        </article>
        <aside className="docs-side" aria-label="Example">
          <CodeSample title={sample.title} code={sample.code} />
        </aside>
      </div>
    </div>
  );
}
