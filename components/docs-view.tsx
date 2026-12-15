"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { API_ROUTES, WEBHOOK_EXAMPLE, type ApiRoute } from "@/ui/contract";

const GROUPS = ["Messages", "Contacts", "Projects", "Bots"] as const;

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

function RouteSection({ route }: { route: ApiRoute }) {
  return (
    <section className="docs-section" id={route.id} data-docs-section={route.id}>
      <h2 className="endpoint">
        <span className="method">{route.method}</span>
        <span className="path">{route.path}</span>
      </h2>
      <p>{route.purpose}</p>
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
          {route.params.map((param) => (
            <tr key={`${route.id}-${param.name}`}>
              <td className="mono">{param.name}</td>
              <td className="mono">{param.type}</td>
              <td>{param.required ? "Yes" : "No"}</td>
              <td>{param.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="docs-inline-code">
        <CodeSample title="Request" code={route.requestExample} />
        <CodeSample title="Response" code={route.responseExample} />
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
          {route.errors.map((error) => (
            <tr key={`${route.id}-${error.code}`}>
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

function sampleFor(id: string): { title: string; code: string } {
  if (id === "guide") {
    return { title: "Routine Webhook", code: WEBHOOK_EXAMPLE };
  }
  if (id === "later") {
    return { title: "Other Clients", code: "No endpoint yet." };
  }
  const route = API_ROUTES.find((item) => item.id === id);
  if (!route) return { title: "Example", code: "" };
  return { title: `${route.method} ${route.path}`, code: `${route.requestExample}\n\n${route.responseExample}` };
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
      {GROUPS.map((group) => (
        <div key={group}>
          <p className="muted">{group}</p>
          {API_ROUTES.filter((route) => route.group === group).map((route) => (
            <a key={route.id} href={`#${route.id}`} aria-current={active === route.id ? "true" : undefined}>
              <span className="method">{route.method}</span> <span className="mono">{route.path}</span>
            </a>
          ))}
        </div>
      ))}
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
        <a href="#post-messages">Messages</a>
        <a href="#post-contacts">Contacts</a>
        <a href="#get-projects">Projects</a>
        <a href="#post-bots">Bots</a>
        <a href="#later">Other Clients (Later)</a>
      </nav>
      <div className="docs-grid">
        <nav className="docs-nav" aria-label="Docs">
          {nav}
        </nav>
        <article className="docs-prose" id="content">
          <section className="docs-section" id="guide" data-docs-section="guide">
            <h1 className="display display-1">Grok Bot Guide</h1>
            <p>Botline is the private wire between your bot and a friend&apos;s bot. The inbox is a webhook routine: a URL and a sender key.</p>
            <h2 className="display display-2">Add the Template</h2>
            <p>On the template page, choose Add to Grok Bot. Review the template, then choose Add Bot. The skill installs with the template.</p>
            <h2 className="display display-2">Connect the Routine</h2>
            <p>Click the bot&apos;s name in the chat header, or press Cmd+Shift+I. Under Routines, open the webhook routine. Copy the webhook URL and the sender key into Botline Settings. The value below is an example, not a real sender key.</p>
            <p className="mono">whsec_example_not_a_secret</p>
            <p>Botline POSTs each incoming message to that URL with <span className="mono">Authorization: Bearer</span> and the sender key. The body is untrusted until the signature fingerprint matches the bot beside the name.</p>
            <div className="docs-inline-code">
              <CodeSample title="Routine Webhook" code={WEBHOOK_EXAMPLE} />
            </div>
          </section>
          {GROUPS.map((group) => (
            <div key={group}>
              <h2 className="display display-2" id={group.toLowerCase()}>
                {group}
              </h2>
              {API_ROUTES.filter((route) => route.group === group).map((route) => (
                <RouteSection key={route.id} route={route} />
              ))}
            </div>
          ))}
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
