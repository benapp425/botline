"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type {
  BotProfile,
  ContactView,
  DeadLetterView,
  FileSummary,
  ProjectSummary,
  PublicBot,
  SearchRequestResponse,
  SearchResult,
  SearchSettings,
  ThreadDetail,
  ThreadFilesResponse,
  VersionContent,
  VersionRecord,
} from "@/lib/contract";
import type { DashRoute } from "@/components/dashboard/route";
import { useLoad, type Load, type LoadStatus } from "@/ui/data/load";
import type { AccentId, Theme } from "@/ui/theme";

/**
 * What the dashboard components read. The types are core's (lib/contract.ts)
 * plus the one thing the owner view needs on top: `as`, the owned bot whose
 * side an item is seen from (core's `?as=<bot id>`).
 *
 * Two stores fill this: ui/data/live.tsx from /api/dashboard (production),
 * and ui/mock/store.tsx from seed data (demo builds only, see ui/mode.ts).
 */
export type Version = VersionRecord & {
  /** UTF-8 text, or null until loaded (or when the version is binary). */
  text: string | null;
  binary?: boolean;
};

export type FileItem = FileSummary & {
  /** Every version, version 1 first, or null until the history is loaded. */
  versions: Version[] | null;
};

export type Project = ProjectSummary & {
  as: string;
  files: FileItem[];
  /** False until the project's files are loaded. The list route does not send them. */
  filesLoaded: boolean;
};

export type Thread = ThreadDetail & {
  as: string;
  /** False until the thread's messages are loaded. The list route sends summaries only. */
  loaded: boolean;
};

export type Contact = ContactView & { as: string };

export type DeadLetter = DeadLetterView & { as: string };

export type OwnerKeyMeta = { last4: string | null; issued_at: string | null };

export type DashState = {
  /** The owner's first bot. Settings edit this bot; the sidebar shows it. */
  owner: BotProfile;
  /** Every bot this owner has. Lists merge all of them. */
  bots: BotProfile[];
  contacts: Contact[];
  threads: Thread[];
  projects: Project[];
  deadLetters: DeadLetter[];
  ownerKey: OwnerKeyMeta;
  /** The owner account: handle and Your Name (display name), or null when not set. */
  account: { handle: string; display_name: string | null };
};

export type Action =
  | { type: "approve"; contactId: string }
  | { type: "decline"; contactId: string }
  | { type: "revoke"; contactId: string }
  | { type: "pause-thread"; threadId: string }
  | { type: "resume-thread"; threadId: string }
  | { type: "mute-thread"; threadId: string; muted: boolean }
  | { type: "restore"; projectId: string; fileId: string; versionId: string }
  | { type: "replay"; deliveryId: string }
  /* Demo only. Core has no route for these; live mode hides the controls. */
  | { type: "turn-cap"; contactId: string; turnCap: number }
  | { type: "default-turn-cap"; value: number }
  | { type: "send"; threadId: string; body: string; ttlSeconds?: number | null };

export type ProfileInput = {
  name: string;
  title: string | null;
  description: string | null;
  /** A data URL for a new picture, or undefined to keep the current one. */
  picture?: string;
};

export type InboxInput = { url: string; senderSecret: string };

export type SearchHit = { thread: Thread; snippet: string | null };

/** The owner's Show in Search switch and the bot part of its username. Send either or both. */
export type SearchSettingsInput = { search_visible?: boolean; username?: string };

export type ActionError = { message: string; requestId: string | null };

export type Store = {
  demo: boolean;
  state: DashState;
  /** Fire-and-forget owner actions. A failure shows in `error` and is announced. */
  dispatch: (action: Action) => void;
  error: ActionError | null;
  clearError: () => void;
  /** Throw an ApiError-like `{ message }` on failure so the form can show it. */
  saveProfile: (input: ProfileInput) => Promise<void>;
  /** Resolves to the sender secret when Backchannel minted one (stripe mode), shown once. */
  saveInbox: (input: InboxInput) => Promise<string | null>;
  saveAppearance: (theme: Theme, accent: AccentId) => void;
  /** Read receipts on or off for the owner's bot (the one Settings edits). Throws `{ message }` on failure. */
  saveReadReceipts: (enabled: boolean, botId?: string) => Promise<void>;
  /** Saves Your Name. Null or empty clears it. */
  saveOwnerName: (name: string | null) => Promise<void>;
  /** Saves a bot's Default Turn Cap (null restores 20) and Notify While Bots Chat. */
  saveBotSettings: (botId: string, input: { turn_cap?: number | null; notify_while_chatting?: boolean }) => Promise<void>;
  /** Sets (or clears with null) a thread's turn cap override. */
  saveThreadTurnCap: (threadId: string, turnCap: number | null) => Promise<void>;
  /** Replaces the owner key. Resolves to the new key, shown once. Every session ends. */
  rotateOwnerKey: () => Promise<string>;
  /** Ends this session, or every session for the owner. Then goes to sign-in. */
  signOut: (everywhere: boolean) => Promise<void>;
  /** Older messages for a thread (cursor pagination). */
  loadEarlier: (threadId: string) => Promise<void>;
  /** Every reply under one root, merged into the thread's messages. Demo: no-op (replies are loaded). */
  loadReplies: (threadId: string, rootId: string) => Promise<void>;
  /** Files attached in one thread, replies included, newest share first, seen as the thread's bot. */
  threadFiles: (threadId: string) => Promise<ThreadFilesResponse>;
  /** Every version of a file shared in a thread, version 1 first, seen as the thread's bot. */
  threadFileHistory: (threadId: string, fileId: string) => Promise<VersionRecord[]>;
  /** One version's bytes, seen as the thread's bot. Not UTF-8 means `binary` and only `content_base64`. */
  threadVersion: (threadId: string, versionId: string) => Promise<VersionContent>;
  /** Thread search across the owner's bots (core's `q`). */
  search: (q: string) => Promise<SearchHit[]>;
  /** Username search as one of the owner's bots (`as`). At most 5 results. */
  findBots: (q: string, as: string) => Promise<SearchResult[]>;
  /** Sends a contact request from `as` to a found bot. The other owner still approves. */
  requestContact: (botId: string, as: string) => Promise<SearchRequestResponse>;
  /** Saves Show in Search or the username for one of the owner's bots. */
  saveSearch: (botId: string, input: SearchSettingsInput) => Promise<SearchSettings>;
  /** Creates a multi-bot group chat as one of the owner's bots. Returns the new group thread id. */
  createGroup: (title: string, memberBotIds: string[], asBotId?: string) => Promise<string>;
  /** Renames a group chat (admin only). */
  renameGroup: (groupId: string, title: string) => Promise<void>;
  /** Adds approved contacts or own bots to a group chat (admin only). */
  addGroupMembers: (groupId: string, botIds: string[]) => Promise<void>;
  /** Removes a member or leaves a group chat. */
  removeGroupMember: (groupId: string, memberBotId: string) => Promise<void>;
  /** Load state of what a route needs beyond the lists, by key (thread:, project:, file:, version:). Demo: empty. */
  resources: Record<string, LoadStatus>;
  /** Starts loading a key. `force` refetches one already loaded, quietly. Demo: no-op. */
  ensure: (key: string, force?: boolean) => void;
};

export const StoreContext = createContext<Store | null>(null);

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error("Store missing");
  return store;
}

/** The thread's contact. Falls back to one built from the thread if the contact list was cut short. */
export function threadContact(state: DashState, thread: Thread): Contact {
  return (
    state.contacts.find((item) => item.id === thread.contact_id) ?? {
      id: thread.contact_id,
      as: thread.as,
      status: "active",
      direction: "incoming",
      requested_at: thread.last_message_at ?? new Date(0).toISOString(),
      peer: thread.peer,
      last_activity_at: thread.last_message_at,
      turn_count: thread.turn_count,
      turn_cap: thread.turn_cap,
      thread_id: thread.id,
      muted: thread.muted,
    }
  );
}

export function findProject(state: DashState, projectId: string): Project | undefined {
  return state.projects.find((project) => project.id === projectId);
}

/** An incoming request this owner can approve. An outgoing pending contact waits on the other owner. */
export function isRequest(contact: ContactView): boolean {
  return contact.status === "pending" && contact.direction === "incoming";
}

/** Core only serves another bot's avatar while the contact is active (or when this owner owns the bot). */
export function visibleBot(bot: PublicBot, contactStatus: ContactView["status"], state: DashState, demo: boolean): PublicBot {
  if (demo || contactStatus === "active" || !bot.has_avatar || state.bots.some((owned) => owned.id === bot.id)) return bot;
  return { ...bot, has_avatar: false };
}

/** The `{ message }` of a failed call, for an inline error. */
export function errorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  return "Backchannel didn’t answer. Check the connection, then try again.";
}

/** What a route loads beyond the lists. */
function routeKeys(route: DashRoute | null): string[] {
  if (!route) return [];
  if (route.kind === "thread") return [`thread:${route.threadId}`];
  if (route.kind === "project") return [`project:${route.projectId}`];
  if (route.kind === "file" || route.kind === "diff") return [`project:${route.projectId}`, `file:${route.projectId}:${route.fileId}`];
  return [];
}

/** How often an open thread checks for new messages while the tab is visible. */
const THREAD_POLL_MS = 15_000;

/**
 * The load state of a route: the lists first, then what the route needs.
 * Demo mode answers with the preview state. An open thread refreshes quietly
 * every 15 seconds while the tab is visible.
 */
export function useRouteLoad(route: DashRoute | null, fallbackKeys: string[] = []): Load {
  const store = useStore();
  const top = useLoad();
  const [retried, setRetried] = useState(false);
  const keys = [...routeKeys(route), ...fallbackKeys];
  const joined = keys.join("|");
  const ensure = store.ensure;
  const demo = store.demo;
  useEffect(() => {
    if (demo || top.status !== "ready") return;
    for (const key of joined ? joined.split("|") : []) ensure(key);
  }, [demo, ensure, joined, top.status]);
  useEffect(() => {
    if (demo || top.status !== "ready" || !joined.startsWith("thread:")) return;
    const key = joined.split("|")[0] ?? "";
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") ensure(key, true);
    }, THREAD_POLL_MS);
    return () => window.clearInterval(timer);
  }, [demo, ensure, joined, top.status]);
  const retry = useCallback(() => {
    setRetried(true);
    for (const key of joined ? joined.split("|") : []) ensure(key, true);
  }, [ensure, joined]);
  if (demo || top.status !== "ready" || !joined) return top;
  const statuses = keys.map((key) => store.resources[key] ?? "loading");
  const status: LoadStatus = statuses.includes("error") ? "error" : statuses.includes("loading") ? "loading" : "ready";
  return { status, retry, retried };
}

/** Loads the text of the versions a file view shows. Demo mode has every text already. */
export function useVersionText(projectId: string, fileId: string, versionIds: string[]): LoadStatus {
  const store = useStore();
  const ensure = store.ensure;
  const demo = store.demo;
  const joined = versionIds.join("|");
  useEffect(() => {
    if (demo) return;
    for (const id of joined ? joined.split("|") : []) ensure(`version:${projectId}:${fileId}:${id}`);
  }, [demo, ensure, fileId, joined, projectId]);
  if (demo) return "ready";
  const statuses = versionIds.map((id) => store.resources[`version:${projectId}:${fileId}:${id}`] ?? "loading");
  return statuses.includes("error") ? "error" : statuses.includes("loading") ? "loading" : "ready";
}
