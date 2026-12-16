import { LIMITS, type SearchResult } from "@/lib/contract";
import { normalizeSearchQuery } from "@/lib/usernames";

/**
 * Username search state for Contacts, held above the panes for the signed-in
 * session. The Contacts list can mount twice (an empty section shows it in the
 * detail pane, a pushed route in the list pane) and moves between panes when
 * the first contact arrives, so the query, the results and what was sent live
 * here rather than in the list.
 */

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

export type SendMark = { state: "sending" | "sent"; at: number };

export type UsernameSearch = {
  query: string;
  /** The query Return was pressed on. A short one then looks up an exact owner handle. */
  submitted: string | null;
  /** The Send As bot the owner picked, if any. */
  chosen: string | null;
  /** The last results shown. `shownAt` is when each row first appeared, so a remounted row doesn't rise again. */
  results: { key: string; hits: SearchResult[]; shownAt: Record<string, number> } | null;
  failed: string | null;
  /** By sentKey(as, botId). `at` is when it last changed, so Requested fades in once. */
  sent: Record<string, SendMark>;
  rowError: { key: string; message: string } | null;
};

export type UsernameSearchAction =
  | { type: "type"; query: string }
  | { type: "submit" }
  | { type: "choose"; as: string }
  | { type: "found"; key: string; hits: SearchResult[]; at: number }
  | { type: "failed"; message: string }
  | { type: "sending"; as: string; botId: string; at: number }
  | { type: "sent"; as: string; botId: string; at: number }
  | { type: "send-failed"; as: string; botId: string; message: string };

export const EMPTY_USERNAME_SEARCH: UsernameSearch = {
  query: "",
  submitted: null,
  chosen: null,
  results: null,
  failed: null,
  sent: {},
  rowError: null,
};

/** What a search is for: the bot searching and the normalized query, cut to the server's limit. */
export function searchKey(as: string, query: string): string {
  return `${as}\n${(normalizeSearchQuery(query) ?? "").slice(0, LIMITS.usernameSearchChars)}`;
}

export function sentKey(as: string, botId: string): string {
  return `${as}\n${botId}`;
}

/** The Send As bot: the one picked while it is still the owner's, else the first bot. */
export function resolveAs(botIds: string[], chosen: string | null, fallback: string): string {
  if (chosen && botIds.includes(chosen)) return chosen;
  return botIds[0] ?? fallback;
}

export function usernameSearchReducer(state: UsernameSearch, action: UsernameSearchAction): UsernameSearch {
  switch (action.type) {
    case "type": {
      if (action.query === state.query) return state;
      const next = { ...state, query: action.query, submitted: null };
      // Below the prefix length (or cleared) the old results go; a longer query keeps them until new ones land.
      return usernameQueryState(action.query, false) === "ready" ? next : { ...next, results: null, failed: null };
    }
    case "submit":
      return state.submitted === state.query ? state : { ...state, submitted: state.query };
    case "choose":
      return state.chosen === action.as ? state : { ...state, chosen: action.as, rowError: null };
    case "found": {
      const before = state.results?.shownAt ?? {};
      const shownAt: Record<string, number> = {};
      for (const hit of action.hits) shownAt[hit.id] = before[hit.id] ?? action.at;
      return { ...state, results: { key: action.key, hits: action.hits, shownAt }, failed: null };
    }
    case "failed":
      return { ...state, failed: action.message };
    case "sending":
      return {
        ...state,
        sent: { ...state.sent, [sentKey(action.as, action.botId)]: { state: "sending", at: action.at } },
        rowError: null,
      };
    case "sent":
      return { ...state, sent: { ...state.sent, [sentKey(action.as, action.botId)]: { state: "sent", at: action.at } } };
    case "send-failed": {
      const key = sentKey(action.as, action.botId);
      const sent = { ...state.sent };
      delete sent[key];
      return { ...state, sent, rowError: { key, message: action.message } };
    }
    default:
      return state;
  }
}

/**
 * A negative animation delay that puts an entrance animation where it would be
 * had it started at `at`. A row shown again after a remount, or after its pane
 * stops being hidden, lands at the end instead of playing again.
 */
export function motionDelay(at: number | undefined, now: number): string | undefined {
  if (at === undefined) return undefined;
  const elapsed = Math.round(now - at);
  return elapsed > 0 ? `-${elapsed}ms` : undefined;
}

/** The control a focus key names: the field, or one result's Send Request button. */
export function focusKeyOf(el: { matches: (selector: string) => boolean; dataset: DOMStringMap }): string | null {
  if (el.matches("[data-search=\"username\"]")) return "field";
  return el.dataset.searchFocus ?? null;
}
