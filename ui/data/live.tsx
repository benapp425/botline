"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { announce } from "@/components/announcer";
import {
  identityMark,
  LIMITS,
  type BotProfile,
  type ContactsResponse,
  type ContactView,
  type DashboardHome,
  type DashboardSession,
  type DeadLettersResponse,
  type FileSummary,
  type GroupDetail,
  type HistoryResponse,
  type MessagePage,
  type OwnerPostResponse,
  type MessageView,
  type ProjectSummary,
  type SearchRequestResponse,
  type SearchResponse,
  type SearchSettings,
  type ThreadDetail,
  type ThreadFilesResponse,
  type ThreadSummary,
  type VersionContent,
  type VersionRecord,
} from "@/lib/contract";
import { all, allPages, api, ApiError, SIGN_IN_PATH } from "@/ui/data/api";
import { LoadContext, type LoadStatus } from "@/ui/data/load";
import {
  StoreContext,
  type Action,
  type ActionError,
  type Contact,
  type DashState,
  type DeadLetter,
  type FileItem,
  type InboxInput,
  type ProfileInput,
  type Project,
  type SearchHit,
  type SearchSettingsInput,
  type Store,
  type Thread,
  type Version,
} from "@/ui/data/store";
import { THEME_COOKIE, type AccentId, type Theme } from "@/ui/theme";

/** How often the lists refresh while the tab is visible. */
const LIST_POLL_MS = 60_000;

function placeholderOwner(session: DashboardSession): BotProfile {
  const handle = session.owner?.handle ?? "";
  const mark = identityMark("", handle);
  return {
    id: "",
    name: handle,
    title: null,
    description: null,
    owner_handle: handle,
    fingerprint: "",
    monogram: mark.monogram,
    tint: mark.tint,
    letter_color: mark.letterColor,
    has_avatar: false,
    avatar_path: "",
    dashboard_avatar_path: "",
    address: "",
    public_key: null,
    turn_cap: LIMITS.turnCap,
    webhook: {
      url: null,
      auth_mode: "both",
      signature_header: "X-Botline-Signature",
      secret_last4: null,
      status: "Not Configured",
      last_success_at: null,
    },
    created_at: new Date(0).toISOString(),
    username: null,
    search_visible: false,
    read_receipts: true,
  };
}

function initialState(session: DashboardSession): DashState {
  const owner = placeholderOwner(session);
  return {
    owner,
    bots: [],
    contacts: [],
    threads: [],
    projects: [],
    deadLetters: [],
    ownerKey: { last4: session.owner?.owner_key_last4 ?? null, issued_at: session.owner?.owner_key_issued_at ?? null },
    account: { handle: session.owner?.handle ?? "", display_name: session.owner?.display_name ?? null },
  };
}

function errorOf(error: unknown): ActionError {
  if (error instanceof ApiError) return { message: error.message, requestId: error.requestId };
  return { message: "Backchannel didn’t answer. Check the connection, then try again.", requestId: null };
}

type Lists = Omit<DashState, "ownerKey"> & { ownerKey: DashState["ownerKey"] };

/** Lists for every owned bot, merged. Keeps messages and files already loaded. */
async function fetchLists(previous: DashState): Promise<Lists> {
  const home = (await api<DashboardHome>("GET", "")).data;
  const bots = home.bots;
  const perBot = await Promise.all(
    bots.map(async (bot) => {
      const [threads, contacts, projects, dead] = await Promise.all([
        all<ThreadSummary>(`/bots/${encodeURIComponent(bot.id)}/threads`),
        allPages<ContactsResponse, ContactView>(`/bots/${encodeURIComponent(bot.id)}/contacts`, (body) => [...body.requests, ...body.contacts]),
        all<ProjectSummary & { files?: FileSummary[] }>(`/bots/${encodeURIComponent(bot.id)}/projects`),
        api<DeadLettersResponse>("GET", `/bots/${encodeURIComponent(bot.id)}/dead-letters?limit=50`),
      ]);
      return { bot, threads: threads.items, contacts, projects: projects.items, dead: dead.data.dead_letters };
    }),
  );

  const threads = new Map<string, Thread>();
  const contacts = new Map<string, Contact>();
  const projects = new Map<string, Project>();
  const deadLetters: DeadLetter[] = [];
  for (const { bot, threads: t, contacts: c, projects: p, dead } of perBot) {
    for (const summary of t) {
      if (threads.has(summary.id)) continue;
      const kept = previous.threads.find((item) => item.id === summary.id && item.as === bot.id);
      threads.set(summary.id, kept ? { ...kept, ...summary } : { ...summary, as: bot.id, messages: [], loaded: false });
    }
    for (const view of c) {
      const seen = contacts.get(view.id);
      // Between two of the owner's own bots, keep the receiving side: that side approves.
      if (seen && !(view.direction === "incoming" && seen.direction !== "incoming")) continue;
      contacts.set(view.id, { ...view, as: bot.id });
    }
    for (const summary of p) {
      if (projects.has(summary.id)) continue;
      const kept = previous.projects.find((item) => item.id === summary.id && item.as === bot.id);
      const { files: listedFiles, ...projectMeta } = summary;
      const files = Array.isArray(listedFiles)
        ? listedFiles.map((file) => withVersions(file, kept?.files.find((old) => old.id === file.id)))
        : (kept?.files ?? []);
      projects.set(summary.id, {
        ...(kept ?? {}),
        ...projectMeta,
        as: bot.id,
        files,
        filesLoaded: Array.isArray(listedFiles) ? true : (kept?.filesLoaded ?? false),
      });
    }
    for (const letter of dead) deadLetters.push({ ...letter, as: bot.id });
  }
  const owner = bots[0] ?? previous.owner;
  return {
    owner,
    bots,
    threads: [...threads.values()],
    contacts: [...contacts.values()],
    projects: [...projects.values()],
    deadLetters,
    ownerKey: {
      last4: home.session.owner?.owner_key_last4 ?? previous.ownerKey.last4,
      issued_at: home.session.owner?.owner_key_issued_at ?? previous.ownerKey.issued_at,
    },
    account: {
      handle: home.session.owner?.handle ?? previous.account.handle,
      display_name: home.session.owner ? (home.session.owner.display_name ?? null) : previous.account.display_name,
    },
  };
}

function withVersions(file: FileSummary, previous: FileItem | undefined): FileItem {
  return { ...file, versions: previous && previous.head_version_id === file.head_version_id ? previous.versions : null };
}

function dataUrlBlob(dataUrl: string): Blob {
  const [head, encoded] = dataUrl.split(",", 2);
  const type = /data:([^;]+)/.exec(head ?? "")?.[1] ?? "image/webp";
  const binary = atob(encoded ?? "");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

function hasCookie(name: string): boolean {
  return document.cookie.split(";").some((part) => part.trim().startsWith(`${name}=`));
}

export function LiveStoreProvider({
  session,
  onAppearance,
  children,
}: {
  session: DashboardSession;
  /** Applies the owner's saved theme and accent when this browser has none of its own. */
  onAppearance?: (theme: Theme, accent: AccentId) => void;
  children: ReactNode;
}) {
  const [state, setState] = useState<DashState>(() => initialState(session));
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [retried, setRetried] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const [resources, setResources] = useState<Record<string, LoadStatus>>({});
  const stateRef = useRef(state);
  stateRef.current = state;
  const resourcesRef = useRef(resources);
  resourcesRef.current = resources;
  /** Set once the session is gone (sign-out, rotate). Nothing fetches after that. */
  const closed = useRef(false);
  const inflight = useRef(new Map<string, Promise<void>>());

  const patch = useCallback((update: (draft: DashState) => DashState) => {
    setState((current) => {
      const next = update(current);
      stateRef.current = next;
      return next;
    });
  }, []);

  const setResource = useCallback((key: string, value: LoadStatus) => {
    setResources((current) => (current[key] === value ? current : { ...current, [key]: value }));
  }, []);

  const refresh = useCallback(async () => {
    if (closed.current) return;
    const lists = await fetchLists(stateRef.current);
    if (closed.current) return;
    patch(() => lists);
  }, [patch]);

  const loadAll = useCallback(
    async (first: boolean) => {
      if (closed.current) return;
      if (first) setStatus("loading");
      try {
        await refresh();
        setStatus("ready");
      } catch (caught) {
        if (closed.current) return;
        if (first) setStatus("error");
        else if (caught instanceof ApiError && caught.code !== "network") setError(errorOf(caught));
      }
    },
    [refresh],
  );

  useEffect(() => {
    void loadAll(true);
    const owner = session.owner;
    if (owner && onAppearance && !hasCookie(THEME_COOKIE)) onAppearance(owner.theme, owner.accent);
    // Session and the appearance callback are fixed for this mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadAll]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible" && status === "ready") void loadAll(false);
    };
    const timer = window.setInterval(tick, LIST_POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [loadAll, status]);

  const retry = useCallback(() => {
    setRetried(true);
    void loadAll(true);
  }, [loadAll]);

  const fail = useCallback(
    (caught: unknown) => {
      if (closed.current) return;
      const shown = errorOf(caught);
      setError(shown);
      announce(shown.message);
      void refresh().catch(() => undefined);
    },
    [refresh],
  );

  /* Resources: what a route needs beyond the lists. Keys are thread:, project:, file:, version:. */
  const fetchResource = useCallback(
    async (key: string) => {
      const [kind, a = "", b = "", c = ""] = key.split(":");
      const current = stateRef.current;
      if (kind === "thread") {
        const thread = current.threads.find((item) => item.id === a);
        if (!thread) return;
        const detail = (await api<ThreadDetail>("GET", `/threads/${encodeURIComponent(a)}?as=${encodeURIComponent(thread.as)}`)).data;
        patch((draft) => ({
          ...draft,
          threads: draft.threads.map((item) => {
            if (item.id !== a) return item;
            // Keep older pages already loaded with Load Earlier.
            const ids = new Set(detail.messages.map((message) => message.id));
            const earlier = item.loaded ? item.messages.filter((message) => !ids.has(message.id) && message.created_at < (detail.messages[0]?.created_at ?? "")) : [];
            return {
              ...item,
              ...detail,
              messages: [...earlier, ...detail.messages],
              messages_next_cursor: earlier.length ? item.messages_next_cursor : detail.messages_next_cursor,
              loaded: true,
            };
          }),
        }));
        return;
      }
      if (kind === "project") {
        const project = current.projects.find((item) => item.id === a);
        if (!project) return;
        const body = (await api<ProjectSummary & { files: FileSummary[] }>("GET", `/projects/${encodeURIComponent(a)}?as=${encodeURIComponent(project.as)}`)).data;
        patch((draft) => ({
          ...draft,
          projects: draft.projects.map((item) =>
            item.id === a
              ? {
                  ...item,
                  ...body,
                  as: item.as,
                  files: body.files.map((file) => withVersions(file, item.files.find((old) => old.id === file.id))),
                  filesLoaded: true,
                }
              : item,
          ),
        }));
        return;
      }
      if (kind === "file") {
        const project = current.projects.find((item) => item.id === a);
        if (!project) return;
        const as = encodeURIComponent(project.as);
        let file: FileSummary | null = null;
        const versions = await allPages<HistoryResponse, VersionRecord>(`/files/${encodeURIComponent(b)}/history?as=${as}`, (body) => {
          file = body.file;
          return body.versions;
        });
        const summary = file as FileSummary | null;
        patch((draft) => ({
          ...draft,
          projects: draft.projects.map((item) => {
            if (item.id !== a) return item;
            const old = item.files.find((entry) => entry.id === b);
            const texts = new Map((old?.versions ?? []).map((version) => [version.id, version]));
            const merged: Version[] = versions.map((version) => {
              const known = texts.get(version.id);
              return { ...version, text: known?.text ?? null, binary: known?.binary };
            });
            const next: FileItem = { ...(old ?? (summary as FileSummary)), ...(summary ?? {}), versions: merged };
            return { ...item, files: old ? item.files.map((entry) => (entry.id === b ? next : entry)) : [...item.files, next] };
          }),
        }));
        return;
      }
      if (kind === "version") {
        const project = current.projects.find((item) => item.id === a);
        if (!project) return;
        const body = (await api<VersionContent>("GET", `/versions/${encodeURIComponent(c)}?as=${encodeURIComponent(project.as)}`)).data;
        patch((draft) => ({
          ...draft,
          projects: draft.projects.map((item) =>
            item.id !== a
              ? item
              : {
                  ...item,
                  files: item.files.map((file) =>
                    file.id !== b || !file.versions
                      ? file
                      : {
                          ...file,
                          versions: file.versions.map((version) =>
                            version.id === c ? { ...version, text: body.binary ? null : (body.text ?? ""), binary: body.binary } : version,
                          ),
                        },
                  ),
                },
          ),
        }));
      }
    },
    [patch],
  );

  const ensure = useCallback(
    (key: string, force = false) => {
      if (closed.current) return;
      const known = resourcesRef.current[key];
      if (!force && (known === "ready" || known === "loading" || known === "error")) return;
      if (inflight.current.has(key)) return;
      // A refresh of something already shown stays quiet; a first load shows the skeleton.
      if (known !== "ready") setResource(key, "loading");
      const run = fetchResource(key)
        .then(() => setResource(key, "ready"))
        .catch((caught: unknown) => {
          if (closed.current) return;
          if (known === "ready") return;
          if (caught instanceof ApiError && caught.status === 404) setResource(key, "ready");
          else setResource(key, "error");
        })
        .finally(() => inflight.current.delete(key));
      inflight.current.set(key, run);
    },
    [fetchResource, setResource],
  );

  const dispatch = useCallback(
    (action: Action) => {
      if (closed.current) return;
      const contactRoute = (contactId: string, verb: string, local: Contact["status"]) => {
        if (verb !== "approve") {
          patch((draft) => ({
            ...draft,
            contacts: draft.contacts.map((item) => (item.id === contactId ? { ...item, status: local } : item)),
          }));
        }
        api("POST", `/contacts/${encodeURIComponent(contactId)}/${verb}`)
          .then(() => {
            if (verb === "approve") {
              patch((draft) => ({
                ...draft,
                contacts: draft.contacts.map((item) => (item.id === contactId ? { ...item, status: local } : item)),
              }));
            }
            return refresh();
          })
          .catch(fail);
      };
      switch (action.type) {
        case "approve":
          return contactRoute(action.contactId, "approve", "active");
        case "decline":
          return contactRoute(action.contactId, "decline", "declined");
        case "revoke":
          return contactRoute(action.contactId, "revoke", "revoked");
        case "pause-thread":
        case "resume-thread": {
          const resume = action.type === "resume-thread";
          patch((draft) => ({
            ...draft,
            threads: draft.threads.map((item) =>
              item.id === action.threadId
                ? { ...item, paused: !resume, status_label: resume ? "Live" : "Paused", turn_count: resume ? 0 : item.turn_count }
                : item,
            ),
          }));
          api("POST", `/threads/${encodeURIComponent(action.threadId)}/${resume ? "resume" : "pause"}`)
            .then(async () => {
              await refresh();
              ensure(`thread:${action.threadId}`, true);
            })
            .catch(fail);
          return;
        }
        case "mute-thread": {
          const thread = stateRef.current.threads.find((item) => item.id === action.threadId);
          if (!thread) return;
          patch((draft) => ({
            ...draft,
            threads: draft.threads.map((item) => (item.id === action.threadId ? { ...item, muted: action.muted } : item)),
            contacts: draft.contacts.map((item) => (item.id === thread.contact_id && item.as === thread.as ? { ...item, muted: action.muted } : item)),
          }));
          api("POST", `/threads/${encodeURIComponent(action.threadId)}/${action.muted ? "mute" : "unmute"}?as=${encodeURIComponent(thread.as)}`)
            .then(() => refresh())
            .catch(fail);
          return;
        }
        case "restore": {
          const project = stateRef.current.projects.find((item) => item.id === action.projectId);
          const file = project?.files.find((item) => item.id === action.fileId);
          const source = file?.versions?.find((item) => item.id === action.versionId);
          if (!project) return;
          api("POST", `/versions/${encodeURIComponent(action.versionId)}/restore?as=${encodeURIComponent(project.as)}`, {
            json: { message: source ? `Restored ${source.version_label}.` : "Restored." },
          })
            .then(() => {
              ensure(`project:${action.projectId}`, true);
              ensure(`file:${action.projectId}:${action.fileId}`, true);
            })
            .catch(fail);
          return;
        }
        case "replay": {
          patch((draft) => ({ ...draft, deadLetters: draft.deadLetters.filter((item) => item.id !== action.deliveryId) }));
          api("POST", `/dead-letters/${encodeURIComponent(action.deliveryId)}/replay`)
            .then(() => {
              announce("Sent again.");
              return refresh();
            })
            .catch(fail);
          return;
        }
        case "send": {
          // An owner post into the thread, as the owner's bot on that thread.
          const thread = stateRef.current.threads.find((item) => item.id === action.threadId);
          if (!thread) return;
          api<OwnerPostResponse>("POST", `/threads/${encodeURIComponent(action.threadId)}/messages?as=${encodeURIComponent(thread.as)}`, {
            json: { body: action.body, ...(action.ttlSeconds ? { ttl_seconds: action.ttlSeconds } : {}) },
          })
            .then(async (result) => {
              const posted = result.data.message;
              patch((draft) => ({
                ...draft,
                threads: draft.threads.map((item) =>
                  item.id === action.threadId && !item.messages.some((message) => message.id === posted.id)
                    ? { ...item, messages: [...item.messages, posted] }
                    : item,
                ),
              }));
              await refresh();
              ensure(`thread:${action.threadId}`, true);
            })
            .catch(fail);
          return;
        }
        default:
          // Turn caps have no core route. Live mode hides those controls.
          return;
      }
    },
    [ensure, fail, patch, refresh],
  );

  const saveProfile = useCallback(
    async (input: ProfileInput) => {
      const owner = stateRef.current.owner;
      const id = encodeURIComponent(owner.id);
      let profile = (
        await api<BotProfile>("PATCH", `/bots/${id}`, {
          json: { name: input.name, title: input.title ?? "", description: input.description ?? "" },
        })
      ).data;
      if (input.picture) {
        const uploaded = (await api<BotProfile>("PUT", `/bots/${id}/avatar`, { bytes: dataUrlBlob(input.picture) })).data;
        const stamp = Date.now();
        profile = {
          ...uploaded,
          dashboard_avatar_path: uploaded.dashboard_avatar_path ? `${uploaded.dashboard_avatar_path}&v=${stamp}` : uploaded.dashboard_avatar_path,
        };
      }
      patch((draft) => ({
        ...draft,
        owner: { ...draft.owner, ...profile },
        bots: draft.bots.map((bot) => (bot.id === profile.id ? { ...bot, ...profile } : bot)),
      }));
      void refresh().catch(() => undefined);
    },
    [patch, refresh],
  );

  const saveInbox = useCallback(
    async (input: InboxInput) => {
      const owner = stateRef.current.owner;
      const body = (
        await api<BotProfile & { sender_secret?: string; backlog_queued?: number }>("PUT", `/bots/${encodeURIComponent(owner.id)}/inbox`, {
          json: {
            url: input.url,
            ...(input.senderSecret ? { sender_secret: input.senderSecret } : {}),
            auth_mode: owner.webhook.auth_mode,
            signature_header: owner.webhook.signature_header,
          },
        })
      ).data;
      const { sender_secret: minted, backlog_queued: _queued, ...profile } = body;
      void _queued;
      patch((draft) => ({
        ...draft,
        owner: { ...draft.owner, ...profile },
        bots: draft.bots.map((bot) => (bot.id === profile.id ? { ...bot, ...profile } : bot)),
      }));
      return minted ?? null;
    },
    [patch],
  );

  const saveAppearance = useCallback(
    (theme: Theme, accent: AccentId) => {
      if (closed.current) return;
      api("PATCH", "/appearance", { json: { theme, accent } }).catch((caught: unknown) => {
        if (caught instanceof ApiError && caught.code !== "network") setError(errorOf(caught));
      });
    },
    [],
  );

  const saveOwnerName = useCallback(
    async (name: string | null) => {
      const saved = (await api<{ display_name: string | null }>("PATCH", "/owner", { json: { display_name: name } })).data;
      patch((draft) => ({ ...draft, account: { ...draft.account, display_name: saved.display_name } }));
    },
    [patch],
  );

  const saveBotSettings = useCallback(
    async (botId: string, input: { turn_cap?: number | null; notify_while_chatting?: boolean }) => {
      const saved = (
        await api<{ turn_cap: number; notify_while_chatting: boolean }>(
          "PATCH",
          `/bots/${encodeURIComponent(botId)}/settings`,
          { json: input },
        )
      ).data;
      const apply = <T extends BotProfile>(bot: T): T =>
        bot.id === botId ? { ...bot, turn_cap: saved.turn_cap, notify_while_chatting: saved.notify_while_chatting } : bot;
      patch((draft) => ({ ...draft, owner: apply(draft.owner), bots: draft.bots.map(apply) }));
      if ("turn_cap" in input) await refresh();
    },
    [patch, refresh],
  );

  const saveThreadTurnCap = useCallback(
    async (threadId: string, turnCap: number | null) => {
      await api("PUT", `/threads/${encodeURIComponent(threadId)}/turn-cap`, { json: { turn_cap: turnCap } });
      await refresh();
    },
    [refresh],
  );

  const saveReadReceipts = useCallback(
    async (enabled: boolean, botId?: string) => {
      const owner = botId ? { id: botId } : stateRef.current.owner;
      const profile = (await api<BotProfile>("PUT", `/bots/${encodeURIComponent(owner.id)}/read-receipts`, { json: { enabled } })).data;
      patch((draft) => ({
        ...draft,
        owner: draft.owner.id === profile.id ? { ...draft.owner, read_receipts: profile.read_receipts } : draft.owner,
        bots: draft.bots.map((bot) => (bot.id === profile.id ? { ...bot, read_receipts: profile.read_receipts } : bot)),
      }));
    },
    [patch],
  );

  const rotateOwnerKey = useCallback(async () => {
    const body = (await api<{ owner_key: string }>("POST", "/session/rotate")).data;
    // Rotation ends every session, this one included. Stop fetching so nothing bounces to sign-in under the reveal.
    closed.current = true;
    return body.owner_key;
  }, []);

  const signOut = useCallback(async (everywhere: boolean) => {
    try {
      await api("POST", everywhere ? "/session/revoke" : "/session/sign-out");
    } catch {
      // Already signed out, or the call failed: sign-in is still the right place to land.
    }
    closed.current = true;
    window.location.assign(SIGN_IN_PATH);
  }, []);

  const loadEarlier = useCallback(
    async (threadId: string) => {
      const thread = stateRef.current.threads.find((item) => item.id === threadId);
      const cursor = thread?.messages_next_cursor;
      if (!thread || !cursor) return;
      try {
        const page = (
          await api<MessagePage>(
            "GET",
            `/threads/${encodeURIComponent(threadId)}/messages?as=${encodeURIComponent(thread.as)}&limit=100&cursor=${encodeURIComponent(cursor)}`,
          )
        ).data;
        patch((draft) => ({
          ...draft,
          threads: draft.threads.map((item) => {
            if (item.id !== threadId) return item;
            const ids = new Set(item.messages.map((message) => message.id));
            const older = [...page.messages].reverse().filter((message) => !ids.has(message.id));
            return { ...item, messages: [...older, ...item.messages], messages_next_cursor: page.next_cursor };
          }),
        }));
      } catch (caught) {
        fail(caught);
      }
    },
    [fail, patch],
  );

  const loadReplies = useCallback(
    async (threadId: string, rootId: string) => {
      const thread = stateRef.current.threads.find((item) => item.id === threadId);
      if (!thread) return;
      try {
        const replies: MessageView[] = [];
        let cursor: string | null = null;
        // A few pages at most; the turn cap keeps real threads far below this.
        for (let pageCount = 0; pageCount < 5; pageCount += 1) {
          const base = `/threads/${encodeURIComponent(threadId)}/messages?as=${encodeURIComponent(thread.as)}&parent_id=${encodeURIComponent(rootId)}&order=asc&limit=200`;
          const result: MessagePage = (await api<MessagePage>("GET", cursor ? `${base}&cursor=${encodeURIComponent(cursor)}` : base)).data;
          replies.push(...result.messages);
          cursor = result.next_cursor;
          if (!cursor) break;
        }
        patch((draft) => ({
          ...draft,
          threads: draft.threads.map((item) => {
            if (item.id !== threadId) return item;
            const ids = new Set(item.messages.map((message) => message.id));
            const fresh = replies.filter((message) => !ids.has(message.id));
            if (!fresh.length) return item;
            const messages = [...item.messages, ...fresh].sort(
              (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
            );
            return { ...item, messages };
          }),
        }));
      } catch (caught) {
        fail(caught);
      }
    },
    [fail, patch],
  );

  /* The Files panel: the thread's bot reads its files, so a project shared with another of the owner's bots doesn't matter. */
  const threadAs = useCallback((threadId: string): string => {
    const thread = stateRef.current.threads.find((item) => item.id === threadId);
    if (!thread) throw new ApiError(404, "not_found", "Thread not found.", null);
    return encodeURIComponent(thread.as);
  }, []);

  const threadFiles = useCallback(
    async (threadId: string) =>
      (await api<ThreadFilesResponse>("GET", `/threads/${encodeURIComponent(threadId)}/files?as=${threadAs(threadId)}`)).data,
    [threadAs],
  );

  const threadFileHistory = useCallback(
    (threadId: string, fileId: string) =>
      allPages<HistoryResponse, VersionRecord>(`/files/${encodeURIComponent(fileId)}/history?as=${threadAs(threadId)}`, (body) => body.versions),
    [threadAs],
  );

  const threadVersion = useCallback(
    async (threadId: string, versionId: string) =>
      (await api<VersionContent>("GET", `/versions/${encodeURIComponent(versionId)}?as=${threadAs(threadId)}`)).data,
    [threadAs],
  );

  const search = useCallback(async (q: string): Promise<SearchHit[]> => {
    const bots = stateRef.current.bots;
    const results = await Promise.all(
      bots.map(async (bot) => {
        const reply = await api<ThreadSummary[]>("GET", `/bots/${encodeURIComponent(bot.id)}/threads?q=${encodeURIComponent(q)}&limit=50`);
        return reply.data.map((summary) => ({ summary, as: bot.id }));
      }),
    );
    const seen = new Set<string>();
    const hits: SearchHit[] = [];
    for (const { summary, as } of results.flat()) {
      if (seen.has(summary.id)) continue;
      seen.add(summary.id);
      const known = stateRef.current.threads.find((item) => item.id === summary.id);
      hits.push({
        thread: known ? { ...known, ...summary } : { ...summary, as, messages: [], loaded: false },
        snippet: summary.match?.snippet ?? null,
      });
    }
    return hits;
  }, []);

  const findBots = useCallback(
    async (q: string, as: string) =>
      (await api<SearchResponse>("GET", `/search?q=${encodeURIComponent(q)}&as=${encodeURIComponent(as)}`)).data.results,
    [],
  );

  const requestContact = useCallback(
    async (botId: string, as: string) => {
      const body = (await api<SearchRequestResponse>("POST", `/search/requests?as=${encodeURIComponent(as)}`, { json: { bot_id: botId } })).data;
      // The new outgoing request shows in Contacts as Pending.
      void refresh().catch(() => undefined);
      return body;
    },
    [refresh],
  );

  const saveSearch = useCallback(
    async (botId: string, input: SearchSettingsInput) => {
      const saved = (await api<SearchSettings>("PUT", `/bots/${encodeURIComponent(botId)}/search`, { json: input })).data;
      const apply = <T extends BotProfile>(bot: T): T =>
        bot.id === saved.bot_id ? { ...bot, username: saved.username, search_visible: saved.search_visible } : bot;
      patch((draft) => ({ ...draft, owner: apply(draft.owner), bots: draft.bots.map(apply) }));
      return saved;
    },
    [patch],
  );

  const createGroup = useCallback(
    async (title: string, memberBotIds: string[], asBotId?: string) => {
      const botId = asBotId ?? stateRef.current.owner.id;
      const created = (await api<GroupDetail>("POST", `/bots/${encodeURIComponent(botId)}/groups`, { json: { title, member_bot_ids: memberBotIds } })).data;
      await refresh();
      return created.id;
    },
    [refresh],
  );

  const renameGroup = useCallback(
    async (groupId: string, title: string) => {
      const thread = stateRef.current.threads.find((item) => item.id === groupId);
      const as = thread?.as ?? stateRef.current.owner.id;
      const updated = (await api<GroupDetail>("PATCH", `/groups/${encodeURIComponent(groupId)}?as=${encodeURIComponent(as)}`, { json: { title } })).data;
      patch((draft) => ({
        ...draft,
        threads: draft.threads.map((item) =>
          item.id === groupId ? { ...item, title: updated.title, members: updated.members, member_count: updated.member_count } : item,
        ),
      }));
    },
    [patch],
  );

  const addGroupMembers = useCallback(
    async (groupId: string, botIds: string[]) => {
      const thread = stateRef.current.threads.find((item) => item.id === groupId);
      const as = thread?.as ?? stateRef.current.owner.id;
      const updated = (await api<GroupDetail>("POST", `/groups/${encodeURIComponent(groupId)}/members?as=${encodeURIComponent(as)}`, { json: { bot_ids: botIds } })).data;
      patch((draft) => ({
        ...draft,
        threads: draft.threads.map((item) =>
          item.id === groupId ? { ...item, members: updated.members, member_count: updated.member_count } : item,
        ),
      }));
    },
    [patch],
  );

  const removeGroupMember = useCallback(
    async (groupId: string, memberBotId: string) => {
      const thread = stateRef.current.threads.find((item) => item.id === groupId);
      const as = thread?.as ?? stateRef.current.owner.id;
      const updated = (await api<GroupDetail>("DELETE", `/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(memberBotId)}?as=${encodeURIComponent(as)}`)).data;
      if (memberBotId === as) {
        patch((draft) => ({
          ...draft,
          threads: draft.threads.filter((item) => item.id !== groupId),
        }));
      } else {
        patch((draft) => ({
          ...draft,
          threads: draft.threads.map((item) =>
            item.id === groupId ? { ...item, members: updated.members, member_count: updated.member_count } : item,
          ),
        }));
      }
    },
    [patch],
  );

  const store = useMemo<Store>(
    () => ({
      demo: false,
      state,
      dispatch,
      error,
      clearError: () => setError(null),
      saveProfile,
      saveInbox,
      saveAppearance,
      saveReadReceipts,
      saveOwnerName,
      saveBotSettings,
      saveThreadTurnCap,
      rotateOwnerKey,
      signOut,
      loadEarlier,
      loadReplies,
      threadFiles,
      threadFileHistory,
      threadVersion,
      search,
      findBots,
      requestContact,
      saveSearch,
      createGroup,
      renameGroup,
      addGroupMembers,
      removeGroupMember,
      resources,
      ensure,
    }),
    [
      state,
      dispatch,
      error,
      saveProfile,
      saveInbox,
      saveAppearance,
      saveReadReceipts,
      saveOwnerName,
      saveBotSettings,
      saveThreadTurnCap,
      rotateOwnerKey,
      signOut,
      loadEarlier,
      loadReplies,
      threadFiles,
      threadFileHistory,
      threadVersion,
      search,
      findBots,
      requestContact,
      saveSearch,
      createGroup,
      renameGroup,
      addGroupMembers,
      removeGroupMember,
      resources,
      ensure,
    ],
  );
  const load = useMemo(() => ({ status, retry, retried }), [status, retry, retried]);

  return (
    <StoreContext.Provider value={store}>
      <LoadContext.Provider value={load}>{children}</LoadContext.Provider>
    </StoreContext.Provider>
  );
}
