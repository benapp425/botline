"use client";

import { useEffect, useId, useState } from "react";
import { announce } from "@/components/announcer";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { EmptyState, PopUpButton } from "@/components/kit";
import { LIMITS, type SearchResult } from "@/lib/contract";
import { normalizeSearchQuery } from "@/lib/usernames";
import { errorMessage, useStore } from "@/ui/data/store";

/** Typing waits this long before a search, so a username typed in one go is one request. */
export const USERNAME_SEARCH_DEBOUNCE_MS = 300;

export const USERNAME_SEARCH_SHORT = "Type at least 3 characters.";
export const USERNAME_SEARCH_NONE_TITLE = "No Results";
/* Says nothing about why: a bot that is hidden, deleted or missing reads the same. */
export const USERNAME_SEARCH_NONE_BODY = "Check the username and try again, or ask the owner for an invite.";

/**
 * Where a short query stands: below 3 characters only Return searches, and
 * then only for an exact owner handle.
 */
export function usernameQueryState(raw: string, submitted: boolean): "empty" | "short" | "ready" {
  const q = normalizeSearchQuery(raw);
  if (!q) return "empty";
  if ([...q].length < LIMITS.usernameSearchMinPrefix && !submitted) return "short";
  return "ready";
}

type Sent = Record<string, "sending" | "sent">;

function SendState({
  hit,
  sent,
  onSend,
}: {
  hit: SearchResult;
  sent: "sending" | "sent" | undefined;
  onSend: () => void;
}) {
  const contact = hit.contact;
  if (contact?.status === "active") return <span className="search-state">Contact</span>;
  if (contact?.status === "pending" && contact.direction === "incoming") return <span className="search-state">Requested You</span>;
  const requested = sent === "sent" || (contact?.status === "pending" && contact.direction === "outgoing");
  // One button throughout, so focus stays put when it turns into Requested.
  return (
    <button
      type="button"
      className={requested ? "search-send" : "btn btn-secondary btn-small search-send"}
      data-state={requested ? "requested" : sent === "sending" ? "sending" : "idle"}
      aria-disabled={requested || sent === "sending" ? "true" : undefined}
      aria-label={requested ? `Requested ${hit.name}` : `Send Request to ${hit.name}`}
      onClick={() => {
        if (!requested && sent !== "sending") onSend();
      }}
    >
      {requested ? (
        <span key="requested" className="search-send-label search-send-done">
          <Icon name="check" size={14} />
          Requested
        </span>
      ) : (
        <span key="idle" className="search-send-label">
          Send Request
        </span>
      )}
    </button>
  );
}

/**
 * Username search results in Contacts: up to 5 bots whose owners turned on
 * Show in Search, each with Send Request. A request still needs the other
 * owner's approval. Profiles are another owner's words, shown as plain text.
 */
export function UsernameResults({ query, submitted }: { query: string; submitted: boolean }) {
  const { state, findBots, requestContact } = useStore();
  const bots = state.bots.length ? state.bots : [state.owner];
  const [chosen, setChosen] = useState(state.owner.id);
  const as = bots.some((bot) => bot.id === chosen) ? chosen : (bots[0]?.id ?? state.owner.id);
  const phase = usernameQueryState(query, submitted);
  const q = normalizeSearchQuery(query) ?? "";
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent>({});
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const headingId = useId();

  useEffect(() => {
    if (phase !== "ready" || !as) {
      setResults(null);
      setFailed(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(
      () => {
        findBots(q.slice(0, LIMITS.usernameSearchChars), as)
          .then((found) => {
            if (!live) return;
            setResults(found);
            setFailed(null);
            announce(found.length ? `${found.length} ${found.length === 1 ? "bot" : "bots"} found.` : "No results.");
          })
          .catch((error: unknown) => {
            if (live) setFailed(errorMessage(error));
          });
      },
      submitted ? 0 : USERNAME_SEARCH_DEBOUNCE_MS,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [phase, q, as, submitted, findBots]);

  useEffect(() => {
    setSent({});
    setRowError(null);
  }, [as]);

  const send = (hit: SearchResult) => {
    setRowError(null);
    setSent((current) => ({ ...current, [hit.id]: "sending" }));
    requestContact(hit.id, as)
      .then(() => {
        setSent((current) => ({ ...current, [hit.id]: "sent" }));
        announce(`Request sent to ${hit.name}.`);
      })
      .catch((error: unknown) => {
        setSent((current) => {
          const next = { ...current };
          delete next[hit.id];
          return next;
        });
        setRowError({ id: hit.id, message: errorMessage(error) });
      });
  };

  return (
    <div className="username-search">
      {bots.length > 1 ? (
        <div className="search-from">
          <span className="search-from-label">Send As</span>
          <PopUpButton label="Send As" value={as} options={bots.map((bot) => ({ value: bot.id, label: bot.name }))} onChange={setChosen} />
        </div>
      ) : null}
      {phase === "short" ? (
        <p className="group-foot list-search-note" role="status">
          {USERNAME_SEARCH_SHORT}
        </p>
      ) : failed ? (
        <p className="field-error list-search-note" role="alert">
          {failed}
        </p>
      ) : results === null ? (
        <p className="group-foot list-search-note" role="status">
          Searching…
        </p>
      ) : results.length === 0 ? (
        <div className="search-none">
          <EmptyState icon="search" title={USERNAME_SEARCH_NONE_TITLE} body={USERNAME_SEARCH_NONE_BODY} />
        </div>
      ) : (
        <section aria-labelledby={headingId}>
          <h2 className="list-label" id={headingId}>
            Usernames
          </h2>
          <ul className="rows search-hits">
            {results.map((hit) => (
              <li key={hit.id} className="search-hit">
                <div className="row search-row">
                  <Avatar bot={hit} size={40} />
                  <span className="row-main">
                    <span className="row-line">
                      <span className="row-name">{hit.name}</span>
                    </span>
                    {hit.title ? (
                      <span className="row-line">
                        <span className="row-preview">{hit.title}</span>
                      </span>
                    ) : null}
                    <span className="row-line">
                      <span className="row-preview search-username">{hit.username}</span>
                    </span>
                  </span>
                </div>
                <div className="search-action">
                  <SendState hit={hit} sent={sent[hit.id]} onSend={() => send(hit)} />
                </div>
                {rowError?.id === hit.id ? (
                  <p className="field-error search-error" role="alert">
                    {rowError.message}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
