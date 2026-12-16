"use client";

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useReducer, useRef, type FocusEvent, type ReactNode } from "react";
import { announce } from "@/components/announcer";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { EmptyState, PopUpButton, Username } from "@/components/kit";
import { LIMITS, type SearchResult } from "@/lib/contract";
import { normalizeSearchQuery } from "@/lib/usernames";
import { errorMessage, useStore } from "@/ui/data/store";
import {
  EMPTY_USERNAME_SEARCH,
  focusKeyOf,
  motionDelay,
  resolveAs,
  searchKey,
  sentKey,
  usernameQueryState,
  usernameSearchReducer,
  type SendMark,
  type UsernameSearch,
} from "@/ui/data/username-search";

export { usernameQueryState } from "@/ui/data/username-search";

/** Typing waits this long before a search, so a username typed in one go is one request. */
export const USERNAME_SEARCH_DEBOUNCE_MS = 300;

export const USERNAME_SEARCH_SHORT = "Type at least 3 characters.";
export const USERNAME_SEARCH_NONE_TITLE = "No Results";
/* Says nothing about why: a bot that is hidden, deleted or missing reads the same. */
export const USERNAME_SEARCH_NONE_BODY = "Check the username and try again, or ask the owner for an invite.";

type UsernameSearchApi = {
  search: UsernameSearch;
  /** The Send As bot. */
  as: string;
  phase: "empty" | "short" | "ready";
  setQuery: (query: string) => void;
  submit: () => void;
  choose: (as: string) => void;
  send: (hit: SearchResult) => void;
  /** Quietly asks again for the results already shown (a list mounting again), without Searching…. */
  revalidate: () => void;
  /** On a list's root: remembers which search control has focus. */
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: (event: FocusEvent<HTMLElement>) => void;
  /** After a commit: if the focused search control was removed with its pane, focus its twin in `root`. */
  restoreFocus: (root: HTMLElement | null) => void;
};

const UsernameSearchContext = createContext<UsernameSearchApi | null>(null);

export function useUsernameSearch(): UsernameSearchApi {
  const api = useContext(UsernameSearchContext);
  if (!api) throw new Error("Missing UsernameSearchProvider");
  return api;
}

function shown(el: Element): boolean {
  if (!el.isConnected || el.closest("[inert], [aria-hidden='true']")) return false;
  return el.getClientRects().length > 0;
}

/**
 * Username search for the signed-in session: one query, one set of results
 * and one record of requests sent, whichever pane the Contacts list is in.
 * The dashboard mounts it per session; signing out leaves the page, which
 * drops it.
 */
export function UsernameSearchProvider({ children }: { children: ReactNode }) {
  const { state, findBots, requestContact } = useStore();
  const [search, dispatch] = useReducer(usernameSearchReducer, EMPTY_USERNAME_SEARCH);
  const botIds = (state.bots.length ? state.bots : [state.owner]).map((bot) => bot.id);
  const as = resolveAs(botIds, search.chosen, state.owner.id);
  const submitted = search.submitted !== null && search.submitted === search.query;
  const phase = usernameQueryState(search.query, submitted);
  const q = (normalizeSearchQuery(search.query) ?? "").slice(0, LIMITS.usernameSearchChars);
  const key = searchKey(as, search.query);
  const current = search.results?.key === key;
  const inflight = useRef<string | null>(null);

  const fetchFor = useCallback(
    (forKey: string, forQ: string, forAs: string, quiet: boolean) => {
      inflight.current = forKey;
      return findBots(forQ, forAs).then(
        (found) => {
          if (inflight.current !== forKey) return;
          inflight.current = null;
          dispatch({ type: "found", key: forKey, hits: found, at: performance.now() });
          if (!quiet) announce(found.length ? `${found.length} ${found.length === 1 ? "bot" : "bots"} found.` : "No results.");
        },
        (error: unknown) => {
          if (inflight.current !== forKey) return;
          inflight.current = null;
          if (!quiet) dispatch({ type: "failed", message: errorMessage(error) });
        },
      );
    },
    [findBots],
  );

  /* One search per query, here rather than in the list, so a list mounted twice or again doesn't ask twice. */
  useEffect(() => {
    if (phase !== "ready" || !as || current) {
      inflight.current = null;
      return;
    }
    const timer = window.setTimeout(() => void fetchFor(key, q, as, false), submitted ? 0 : USERNAME_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      if (inflight.current === key) inflight.current = null;
    };
  }, [phase, q, as, key, current, submitted, fetchFor]);

  const latest = useRef({ phase, as, key, q, current });
  latest.current = { phase, as, key, q, current };
  const revalidate = useCallback(() => {
    const now = latest.current;
    if (now.phase !== "ready" || !now.current || inflight.current === now.key) return;
    void fetchFor(now.key, now.q, now.as, true);
  }, [fetchFor]);

  const send = useCallback(
    (hit: SearchResult) => {
      const from = latest.current.as;
      dispatch({ type: "sending", as: from, botId: hit.id, at: performance.now() });
      requestContact(hit.id, from)
        .then(() => {
          dispatch({ type: "sent", as: from, botId: hit.id, at: performance.now() });
          announce(`Request sent to ${hit.name}.`);
        })
        .catch((error: unknown) => dispatch({ type: "send-failed", as: from, botId: hit.id, message: errorMessage(error) }));
    },
    [requestContact],
  );

  /*
   * Focus: the list holding the focused control can be replaced (an empty
   * Contacts gets its first contact and the list moves panes). The key of the
   * focused search control is kept until focus really leaves it, so the twin
   * in the pane now shown can take it back.
   */
  const focused = useRef<string | null>(null);
  const onFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    focused.current = focusKeyOf(event.target);
  }, []);
  const onBlur = useCallback((event: FocusEvent<HTMLElement>) => {
    const left = event.target;
    const leftKey = focusKeyOf(left);
    if (!leftKey || focused.current !== leftKey) return;
    if (event.relatedTarget) {
      focused.current = null;
      return;
    }
    // Focus went nowhere: a click on the page, or the control was removed. Only a removal keeps the key.
    window.setTimeout(() => {
      if (left.isConnected && focused.current === leftKey && document.activeElement !== left) focused.current = null;
    }, 0);
  }, []);
  const restoreFocus = useCallback((root: HTMLElement | null) => {
    const wanted = focused.current;
    if (!wanted || !root) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const selector = wanted === "field" ? "[data-search=\"username\"]" : `[data-search-focus="${CSS.escape(wanted)}"]`;
    const target = root.querySelector<HTMLElement>(selector);
    if (!target || !shown(target)) return;
    target.focus({ preventScroll: true });
    if (target instanceof HTMLInputElement) target.setSelectionRange(target.value.length, target.value.length);
  }, []);

  const setQuery = useCallback((query: string) => dispatch({ type: "type", query }), []);
  const submit = useCallback(() => dispatch({ type: "submit" }), []);
  const choose = useCallback((next: string) => dispatch({ type: "choose", as: next }), []);

  const api = useMemo<UsernameSearchApi>(
    () => ({ search, as, phase, setQuery, submit, choose, send, revalidate, onFocus, onBlur, restoreFocus }),
    [search, as, phase, setQuery, submit, choose, send, revalidate, onFocus, onBlur, restoreFocus],
  );
  return <UsernameSearchContext.Provider value={api}>{children}</UsernameSearchContext.Provider>;
}

function SendState({
  hit,
  sent,
  shownAt,
  now,
  onSend,
}: {
  hit: SearchResult;
  sent: SendMark | undefined;
  /** When the row first appeared: a Requested that came with the row fades in with it. */
  shownAt: number | undefined;
  now: number;
  onSend: () => void;
}) {
  const contact = hit.contact;
  if (contact?.status === "active") return <span className="search-state">Contact</span>;
  if (contact?.status === "pending" && contact.direction === "incoming") return <span className="search-state">Requested You</span>;
  const requested = sent?.state === "sent" || (contact?.status === "pending" && contact.direction === "outgoing");
  const sending = sent?.state === "sending";
  // One button throughout, so focus stays put when it turns into Requested.
  return (
    <button
      type="button"
      className={requested ? "search-send" : "btn btn-secondary btn-small search-send"}
      data-state={requested ? "requested" : sending ? "sending" : "idle"}
      data-search-focus={`send:${hit.id}`}
      aria-disabled={requested || sending ? "true" : undefined}
      aria-label={requested ? `Requested ${hit.name}` : `Send Request to ${hit.name}`}
      onClick={() => {
        if (!requested && !sending) onSend();
      }}
    >
      {requested ? (
        <span
          key="requested"
          className="search-send-label search-send-done"
          style={{ animationDelay: motionDelay(sent?.state === "sent" ? sent.at : shownAt, now) }}
        >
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
 * The state is the session's (UsernameSearchProvider), so a list that mounts
 * again shows what was there, as it was.
 */
export function UsernameResults() {
  const { state } = useStore();
  const { search, as, phase, choose, send, revalidate } = useUsernameSearch();
  const bots = state.bots.length ? state.bots : [state.owner];
  const headingId = useId();
  const results = search.results;
  // Where each row's entrance would be by now: only rows new to the results rise.
  const now = performance.now();

  /* A list mounting again (back to Contacts) shows the last results at once and asks again quietly. */
  useEffect(() => revalidate(), [revalidate]);

  return (
    <div className="username-search">
      {bots.length > 1 ? (
        <div className="search-from">
          <span className="search-from-label">Send As</span>
          <PopUpButton label="Send As" value={as} options={bots.map((bot) => ({ value: bot.id, label: bot.name }))} onChange={choose} />
        </div>
      ) : null}
      {phase === "short" ? (
        <p className="group-foot list-search-note" role="status">
          {USERNAME_SEARCH_SHORT}
        </p>
      ) : search.failed ? (
        <p className="field-error list-search-note" role="alert">
          {search.failed}
        </p>
      ) : results === null ? (
        <p className="group-foot list-search-note" role="status">
          Searching…
        </p>
      ) : results.hits.length === 0 ? (
        <div className="search-none">
          <EmptyState icon="search" title={USERNAME_SEARCH_NONE_TITLE} body={USERNAME_SEARCH_NONE_BODY} />
        </div>
      ) : (
        <section aria-labelledby={headingId}>
          <h2 className="list-label" id={headingId}>
            Usernames
          </h2>
          <ul className="rows search-hits">
            {results.hits.map((hit) => {
              const mark = sentKey(as, hit.id);
              return (
                <li key={hit.id} className="search-hit" style={{ animationDelay: motionDelay(results.shownAt[hit.id], now) }}>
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
                        <Username username={hit.username} className="row-preview search-username" />
                      </span>
                    </span>
                  </div>
                  <div className="search-action">
                    <SendState hit={hit} sent={search.sent[mark]} shownAt={results.shownAt[hit.id]} now={now} onSend={() => send(hit)} />
                  </div>
                  {search.rowError?.key === mark ? (
                    <p className="field-error search-error" role="alert">
                      {search.rowError.message}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
