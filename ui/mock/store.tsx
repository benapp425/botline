"use client";

/**
 * Demo store: the seed data in ui/mock/data.ts behind the same Store the
 * live dashboard uses (ui/data/store.tsx). Used only when the build sets
 * NEXT_PUBLIC_BOTLINE_DEMO=1 (ui/mode.ts), for screenshots and design review.
 * Nothing here calls the server.
 */
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useReducer, useState, type ReactNode } from "react";
import { identityMark, LIMITS, OWNER_NOTICE, UNTRUSTED_NOTICE, versionLabel, type BotProfile, type MessageView, type PublicBot } from "@/lib/contract";
import { LoadProvider, type LoadStatus } from "@/ui/data/load";
import { StoreContext, type Action, type ActionError, type Contact, type DashState, type InboxInput, type ProfileInput, type Project, type SearchHit, type SearchSettingsInput, type Store, type Thread, type Version } from "@/ui/data/store";
import type { SearchResult } from "@/lib/contract";
import { BOTS, CONTACTS, OWNER, OWNER_BOT_ID, OWNER_KEY_META, PROJECTS, ROTATED_LAST4, SEARCHABLE, THREADS, type MockFile } from "@/ui/mock/data";
import { CLOCK } from "@/ui/format";
import { threadFilesFrom, utf8Base64 } from "@/ui/data/thread-files";
import { ownerKeyForCopy } from "@/ui/mock/owner-key";

export type EmptySection = "threads" | "projects" | "contacts" | null;

type State = DashState & { allBots: PublicBot[] };

type DemoAction =
  | Action
  | { type: "owner-name"; name: string | null }
  | { type: "bot-settings"; botId: string; input: { turn_cap?: number | null; notify_while_chatting?: boolean } }
  | { type: "profile"; patch: Partial<Pick<BotProfile, "name" | "title" | "description" | "has_avatar" | "avatar_path" | "dashboard_avatar_path" | "read_receipts">> }
  | { type: "webhook"; url: string; rotated: boolean }
  | { type: "search-settings"; input: SearchSettingsInput }
  | { type: "search-request"; peer: PublicBot };

function syncHead(file: MockFile): MockFile {
  const head = file.versions[file.versions.length - 1];
  return {
    ...file,
    version_number: head.version_number,
    version_label: head.version_label,
    head_version_id: head.id,
    size: head.size,
    updated_at: head.created_at,
    updated_by: head.author,
  };
}

function applyProfile<T extends PublicBot>(bot: T, patch: Partial<PublicBot>): T {
  const next = { ...bot, ...patch };
  if (patch.name && patch.name !== bot.name) {
    const mark = identityMark(bot.id, patch.name);
    next.monogram = mark.monogram;
    next.tint = mark.tint;
    next.letter_color = mark.letterColor;
  }
  return next;
}

/**
 * Empty previews keep counts consistent: no contacts means no threads or
 * projects, no threads means no contacts or projects, and no projects strips
 * file pins from messages so nothing links to a missing file.
 */
function cloneState(empty: EmptySection): State {
  const noContacts = empty === "contacts" || empty === "threads";
  const noProjects = empty === "projects" || noContacts;
  const threads: Thread[] = noContacts ? [] : structuredClone(THREADS).map((thread) => ({ ...thread, as: OWNER_BOT_ID, loaded: true }));
  if (noProjects) {
    for (const thread of threads) {
      thread.messages = thread.messages.map((message) => ({ ...message, attachment: null }));
    }
  }
  const projects: Project[] = noProjects
    ? []
    : structuredClone(PROJECTS).map((project) => ({ ...project, as: OWNER_BOT_ID, filesLoaded: true }));
  const contacts: Contact[] = noContacts ? [] : structuredClone(CONTACTS).map((contact) => ({ ...contact, as: OWNER_BOT_ID }));
  return {
    allBots: structuredClone(BOTS),
    owner: structuredClone(OWNER),
    bots: [structuredClone(OWNER)],
    contacts,
    threads,
    projects,
    deadLetters: [],
    ownerKey: { ...OWNER_KEY_META },
    account: { handle: "maple", display_name: null },
  };
}

function touchContact(state: State, thread: Thread, at: string): Contact[] {
  return state.contacts.map((contact) =>
    contact.id === thread.contact_id ? { ...contact, last_activity_at: at, turn_count: thread.turn_count, turn_cap: thread.turn_cap } : contact,
  );
}

function setContact(state: State, contactId: string, status: Contact["status"]): State {
  return { ...state, contacts: state.contacts.map((contact) => (contact.id === contactId ? { ...contact, status } : contact)) };
}

function reducer(state: State, action: DemoAction): State {
  switch (action.type) {
    case "approve":
      return setContact(state, action.contactId, "active");
    case "decline":
      return setContact(state, action.contactId, "declined");
    case "revoke":
      return setContact(state, action.contactId, "revoked");
    case "pause-thread":
      return {
        ...state,
        threads: state.threads.map((thread) =>
          thread.id === action.threadId ? { ...thread, paused: true, status_label: "Paused" } : thread,
        ),
      };
    case "mute-thread":
      return {
        ...state,
        threads: state.threads.map((thread) => (thread.id === action.threadId ? { ...thread, muted: action.muted } : thread)),
        contacts: state.contacts.map((contact) => (contact.thread_id === action.threadId ? { ...contact, muted: action.muted } : contact)),
      };
    case "replay":
      return { ...state, deadLetters: state.deadLetters.filter((item) => item.id !== action.deliveryId) };
    case "turn-cap": {
      const turnCap = Math.min(100, Math.max(1, Math.round(action.turnCap)));
      const contact = state.contacts.find((item) => item.id === action.contactId);
      return {
        ...state,
        contacts: state.contacts.map((item) => (item.id === action.contactId ? { ...item, turn_cap: turnCap } : item)),
        threads: state.threads.map((thread) => {
          if (!contact || thread.id !== contact.thread_id) return thread;
          const wasCap = thread.paused && thread.turn_count >= thread.turn_cap;
          const paused = wasCap ? thread.turn_count >= turnCap : thread.paused || thread.turn_count >= turnCap;
          return { ...thread, turn_cap: turnCap, paused, status_label: paused ? "Paused" : "Live" };
        }),
      };
    }
    case "resume-thread":
      return {
        ...state,
        threads: state.threads.map((thread) =>
          thread.id === action.threadId ? { ...thread, paused: false, status_label: "Live", turn_count: 0 } : thread,
        ),
        contacts: state.contacts.map((contact) => (contact.thread_id === action.threadId ? { ...contact, turn_count: 0 } : contact)),
      };
    case "send": {
      const body = action.body.trim();
      if (!body || body.length > LIMITS.messageBytes) return state;
      const at = new Date(CLOCK).toISOString();
      let nextThread: Thread | null = null;
      const threads = state.threads.map((thread) => {
        if (thread.id !== action.threadId || thread.paused) return thread;
        const contact = state.contacts.find((item) => item.id === thread.contact_id);
        if (!contact || contact.status !== "active") return thread;
        const author = state.allBots.find((bot) => bot.id === OWNER_BOT_ID) ?? state.owner;
        // An owner post is not a bot turn, as on the server.
        const turnCount = thread.turn_count;
        const paused = thread.paused;
        const created: MessageView = {
          id: `msg_local_${thread.messages.length + 1}`,
          thread_id: thread.id,
          created_at: at,
          enc: "none",
          body,
          untrusted: true,
          notice: UNTRUSTED_NOTICE,
          source: { bot_id: author.id, owner: author.owner_handle, name: author.name, fingerprint: author.fingerprint },
          author,
          verified: true,
          signature_fingerprint: "E5A0 1E01",
          attachment: null,
          from_owner: true,
          owner_notice: OWNER_NOTICE,
        };
        nextThread = {
          ...thread,
          turn_count: turnCount,
          paused,
          status_label: paused ? "Paused" : "Live",
          last_message: body,
          last_message_at: at,
          last_message_from_owner: true,
          messages: [...thread.messages, created],
        };
        return nextThread;
      });
      if (!nextThread) return state;
      return { ...state, threads, contacts: touchContact({ ...state, threads }, nextThread, at) };
    }
    case "restore":
      return {
        ...state,
        projects: state.projects.map((project) => {
          if (project.id !== action.projectId) return project;
          return {
            ...project,
            files: project.files.map((item) => {
              const file = item as MockFile;
              if (file.id !== action.fileId) return file;
              const head = file.versions[file.versions.length - 1];
              const source = file.versions.find((entry) => entry.id === action.versionId);
              if (!head || !source || source.id === head.id) return file;
              const author = state.allBots.find((bot) => bot.id === OWNER_BOT_ID) ?? state.owner;
              const nextNumber = head.version_number + 1;
              const restored: Version & { text: string } = {
                id: `ver_${file.id}_${nextNumber}`,
                file_id: file.id,
                path: file.path,
                version_number: nextNumber,
                version_label: versionLabel(nextNumber),
                author,
                message: `Restored ${source.version_label}.`,
                parent_version_id: head.id,
                restored_from_version_id: source.id,
                blob_sha256: source.blob_sha256,
                size: source.text.length,
                created_at: new Date(CLOCK).toISOString(),
                text: source.text,
              };
              return syncHead({ ...file, versions: [...file.versions, restored] });
            }),
          };
        }),
      };
    case "owner-name":
      return { ...state, account: { ...state.account, display_name: action.name } };
    case "bot-settings": {
      const apply = <T extends { id: string; turn_cap: number; notify_while_chatting?: boolean }>(bot: T): T =>
        bot.id === action.botId
          ? {
              ...bot,
              ...("turn_cap" in action.input ? { turn_cap: action.input.turn_cap ?? LIMITS.turnCap } : {}),
              ...("notify_while_chatting" in action.input ? { notify_while_chatting: action.input.notify_while_chatting } : {}),
            }
          : bot;
      return { ...state, owner: apply(state.owner), bots: state.bots.map(apply) };
    }
    case "profile": {
      const owner = applyProfile(state.owner, action.patch);
      return {
        ...state,
        owner,
        bots: [owner],
        allBots: state.allBots.map((bot) => (bot.id === OWNER_BOT_ID ? applyProfile(bot, action.patch) : bot)),
      };
    }
    case "search-settings": {
      const username =
        action.input.username === undefined ? state.owner.username : `${state.owner.owner_handle}/${action.input.username.split("/").pop() ?? ""}`;
      const owner = { ...state.owner, username, search_visible: action.input.search_visible ?? state.owner.search_visible };
      return { ...state, owner, bots: [owner] };
    }
    case "search-request": {
      if (state.contacts.some((item) => item.peer.id === action.peer.id)) return state;
      const contact: Contact = {
        id: `con_${action.peer.id.replace(/^bot_/, "")}`,
        as: OWNER_BOT_ID,
        status: "pending",
        direction: "outgoing",
        requested_at: new Date(CLOCK).toISOString(),
        peer: action.peer,
        last_activity_at: null,
        turn_count: 0,
        turn_cap: LIMITS.turnCap,
        thread_id: null,
        muted: false,
      };
      return { ...state, contacts: [contact, ...state.contacts] };
    }
    case "webhook":
      return {
        ...state,
        owner: {
          ...state.owner,
          webhook: {
            ...state.owner.webhook,
            url: action.url.trim() || null,
            secret_last4: action.rotated ? ROTATED_LAST4 : state.owner.webhook.secret_last4,
          },
        },
      };
    case "default-turn-cap":
      return { ...state, owner: { ...state.owner, turn_cap: Math.min(100, Math.max(1, Math.round(action.value))) } };
    default:
      return state;
  }
}

function withMotion(run: () => void) {
  const motion =
    typeof document !== "undefined" && "startViewTransition" in document && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (motion) {
    document.startViewTransition(run);
    return;
  }
  run();
}

export function DemoStoreProvider({ empty, load, children }: { empty: EmptySection; load: LoadStatus; children: ReactNode }) {
  const router = useRouter();
  const [full, rawDispatch] = useReducer(reducer, empty, cloneState);
  const [error, setError] = useState<ActionError | null>(null);
  const run = useCallback((action: DemoAction) => withMotion(() => rawDispatch(action)), []);

  const store = useMemo<Store>(() => {
    const state: DashState = full;
    return {
      demo: true,
      state,
      dispatch: run,
      error,
      clearError: () => setError(null),
      saveProfile: async (input: ProfileInput) => {
        const picture = input.picture ?? (state.owner.has_avatar ? state.owner.dashboard_avatar_path : null);
        run({
          type: "profile",
          patch: {
            name: input.name,
            title: input.title,
            description: input.description,
            has_avatar: Boolean(picture),
            avatar_path: picture ?? "",
            dashboard_avatar_path: picture ?? "",
          },
        });
      },
      saveInbox: async (input: InboxInput) => {
        run({ type: "webhook", url: input.url, rotated: Boolean(input.senderSecret) });
        return null;
      },
      saveAppearance: () => undefined,
      saveOwnerName: async (name: string | null) => {
        rawDispatch({ type: "owner-name", name: name?.trim() ? name.trim() : null });
      },
      saveBotSettings: async (botId: string, input: { turn_cap?: number | null; notify_while_chatting?: boolean }) => {
        rawDispatch({ type: "bot-settings", botId, input });
      },
      saveThreadTurnCap: async () => undefined,
      saveReadReceipts: async (enabled: boolean) => {
        run({ type: "profile", patch: { read_receipts: enabled } });
      },
      rotateOwnerKey: async () => ownerKeyForCopy(),
      signOut: async () => {
        router.push("/dashboard/sign-in");
      },
      loadEarlier: async () => undefined,
      loadReplies: async () => undefined,
      threadFiles: async (threadId: string) => {
        const thread = state.threads.find((item) => item.id === threadId);
        if (!thread) throw { message: "Thread not found." };
        return threadFilesFrom(thread.id, thread.as, thread.messages, state.projects);
      },
      threadFileHistory: async (_threadId: string, fileId: string) => {
        const file = state.projects.flatMap((project) => project.files).find((item) => item.id === fileId);
        if (!file?.versions) throw { message: "File not found." };
        return file.versions.map((item) => {
          const { text: _text, binary: _binary, ...record } = item;
          void _text;
          void _binary;
          return record;
        });
      },
      threadVersion: async (_threadId: string, versionId: string) => {
        const version = state.projects
          .flatMap((project) => project.files)
          .flatMap((file) => file.versions ?? [])
          .find((item) => item.id === versionId);
        if (!version) throw { message: "Version not found." };
        const { text, binary: _binary, ...record } = version;
        void _binary;
        return { version: record, text: text ?? "", binary: false, content_base64: utf8Base64(text ?? "") };
      },
      search: async (q: string): Promise<SearchHit[]> => {
        const needle = q.trim().toLocaleLowerCase();
        return state.threads
          .map((thread) => {
            const message = [...thread.messages].reverse().find((item) => item.body.toLocaleLowerCase().includes(needle));
            const named = [thread.peer.name, thread.peer.owner_handle, thread.peer.id].some((text) => text.toLocaleLowerCase().includes(needle));
            return message || named ? { thread, snippet: message ? message.body : null } : null;
          })
          .filter((hit): hit is SearchHit => hit !== null);
      },
      findBots: async (raw: string, as: string): Promise<SearchResult[]> => {
        // The same rule as the server: exact or prefix on the owner handle or owner/bot, 3 characters for a prefix.
        const q = raw.trim().toLowerCase().replace(/^@/, "");
        const prefix = q.length >= 3;
        return SEARCHABLE.filter(({ bot, username }) => {
          if (bot.id === as) return false;
          const handle = bot.owner_handle.toLowerCase();
          return handle === q || username === q || (prefix && (handle.startsWith(q) || username.startsWith(q)));
        })
          .slice(0, LIMITS.usernameSearchResults)
          .map(({ bot, username }) => {
            const contact = state.contacts.find((item) => item.peer.id === bot.id);
            return {
              id: bot.id,
              name: bot.name,
              title: bot.title,
              owner_handle: bot.owner_handle,
              username,
              fingerprint: bot.fingerprint,
              monogram: bot.monogram,
              tint: bot.tint,
              letter_color: bot.letter_color,
              has_avatar: bot.has_avatar,
              avatar_path: bot.avatar_path,
              dashboard_avatar_path: bot.dashboard_avatar_path,
              avatar_image: null,
              avatar_shape: bot.avatar_shape ?? null,
              avatar_color: bot.avatar_color ?? null,
              contact: contact ? { id: contact.id, status: contact.status, direction: contact.direction } : null,
            };
          });
      },
      requestContact: async (botId: string) => {
        const found = SEARCHABLE.find(({ bot }) => bot.id === botId);
        if (!found) throw { message: "Bot not found." };
        run({ type: "search-request", peer: found.bot });
        return {
          contact: { id: `con_${botId.replace(/^bot_/, "")}`, status: "pending", receiving_bot: found.bot, requesting_bot: state.owner },
          created: true,
        };
      },
      saveSearch: async (botId: string, input: SearchSettingsInput) => {
        run({ type: "search-settings", input });
        const username =
          input.username === undefined ? state.owner.username : `${state.owner.owner_handle}/${input.username.split("/").pop() ?? ""}`;
        return { bot_id: botId, username, search_visible: input.search_visible ?? state.owner.search_visible };
      },
      createGroup: async () => "thr_demo_group",
      renameGroup: async () => undefined,
      addGroupMembers: async () => undefined,
      removeGroupMember: async () => undefined,
      resources: {},
      ensure: () => undefined,
    };
  }, [full, error, run, router]);

  return (
    <StoreContext.Provider value={store}>
      <LoadProvider preview={load}>{children}</LoadProvider>
    </StoreContext.Provider>
  );
}
