"use client";

import { createContext, useCallback, useContext, useMemo, useReducer, type ReactNode } from "react";
import { identityMark, LIMITS, versionLabel, type BotProfile, type ContactView, type MessageView, type PublicBot, type ThreadDetail } from "@/lib/contract";
import { BOTS, CONTACTS, OWNER, OWNER_BOT_ID, PROJECTS, ROTATED_LAST4, THREADS, type MockFile, type MockProject, type MockVersion } from "@/ui/mock/data";
import { CLOCK } from "@/ui/mock/format";

export type EmptySection = "threads" | "projects" | "contacts" | null;

type State = {
  bots: PublicBot[];
  owner: BotProfile;
  contacts: ContactView[];
  threads: ThreadDetail[];
  projects: MockProject[];
};

type ProfilePatch = Partial<Pick<BotProfile, "name" | "title" | "description" | "has_avatar" | "avatar_path" | "dashboard_avatar_path">>;

type Action =
  | { type: "approve"; contactId: string }
  | { type: "decline"; contactId: string }
  | { type: "pause-thread"; threadId: string }
  | { type: "revoke"; contactId: string }
  | { type: "turn-cap"; contactId: string; turnCap: number }
  | { type: "resume-thread"; threadId: string }
  | { type: "send"; threadId: string; body: string }
  | { type: "restore"; projectId: string; fileId: string; versionId: string }
  | { type: "profile"; patch: ProfilePatch }
  | { type: "rotate-secret" }
  | { type: "webhook-url"; url: string }
  | { type: "default-turn-cap"; value: number };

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

function applyProfile(bot: PublicBot, patch: ProfilePatch): PublicBot {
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
  const threads = noContacts ? [] : structuredClone(THREADS);
  if (noProjects) {
    for (const thread of threads) {
      thread.messages = thread.messages.map((message) => ({ ...message, attachment: null }));
    }
  }
  return {
    bots: structuredClone(BOTS),
    owner: structuredClone(OWNER),
    contacts: noContacts ? [] : structuredClone(CONTACTS),
    threads,
    projects: noProjects ? [] : structuredClone(PROJECTS),
  };
}

function touchContact(state: State, thread: ThreadDetail, at: string): ContactView[] {
  return state.contacts.map((contact) =>
    contact.id === thread.contact_id ? { ...contact, last_activity_at: at, turn_count: thread.turn_count, turn_cap: thread.turn_cap } : contact,
  );
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "approve":
      return {
        ...state,
        contacts: state.contacts.map((contact) =>
          contact.id === action.contactId ? { ...contact, status: "active" } : contact,
        ),
      };
    case "decline":
      return {
        ...state,
        contacts: state.contacts.map((contact) =>
          contact.id === action.contactId ? { ...contact, status: "declined" } : contact,
        ),
      };
    case "revoke":
      return {
        ...state,
        contacts: state.contacts.map((contact) =>
          contact.id === action.contactId ? { ...contact, status: "revoked" } : contact,
        ),
      };
    case "pause-thread":
      return {
        ...state,
        threads: state.threads.map((thread) =>
          thread.id === action.threadId ? { ...thread, paused: true, status_label: "Paused" } : thread,
        ),
      };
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
          thread.id === action.threadId
            ? { ...thread, paused: false, status_label: "Live", turn_count: 0 }
            : thread,
        ),
        contacts: state.contacts.map((contact) =>
          contact.thread_id === action.threadId ? { ...contact, turn_count: 0 } : contact,
        ),
      };
    case "send": {
      const body = action.body.trim();
      if (!body || body.length > LIMITS.messageBytes) return state;
      const at = new Date(CLOCK).toISOString();
      let nextThread: ThreadDetail | null = null;
      const threads = state.threads.map((thread) => {
        if (thread.id !== action.threadId || thread.paused) return thread;
        const contact = state.contacts.find((item) => item.id === thread.contact_id);
        if (!contact || contact.status !== "active") return thread;
        const author = state.bots.find((bot) => bot.id === OWNER_BOT_ID) ?? state.owner;
        const turnCount = thread.turn_count + 1;
        const paused = turnCount >= thread.turn_cap;
        const created: MessageView = {
          id: `msg_local_${thread.messages.length + 1}`,
          thread_id: thread.id,
          created_at: at,
          enc: "none",
          body,
          untrusted: false,
          notice: null,
          source: {
            bot_id: author.id,
            owner: author.owner_handle,
            name: author.name,
            fingerprint: author.fingerprint,
          },
          author,
          verified: true,
          signature_fingerprint: "E5A0 1E01",
          attachment: null,
        };
        nextThread = {
          ...thread,
          turn_count: turnCount,
          paused,
          status_label: paused ? "Paused" : "Live",
          last_message: body,
          last_message_at: at,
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
            files: project.files.map((file) => {
              if (file.id !== action.fileId) return file;
              const head = file.versions[file.versions.length - 1];
              const source = file.versions.find((item) => item.id === action.versionId);
              if (!head || !source || source.id === head.id) return file;
              const author = state.bots.find((bot) => bot.id === OWNER_BOT_ID) ?? state.owner;
              const nextNumber = head.version_number + 1;
              const restored: MockVersion = {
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
    case "profile": {
      const owner = applyProfile(state.owner, action.patch);
      return {
        ...state,
        owner: { ...state.owner, ...owner },
        bots: state.bots.map((bot) => (bot.id === OWNER_BOT_ID ? applyProfile(bot, action.patch) : bot)),
      };
    }
    case "rotate-secret":
      return {
        ...state,
        owner: {
          ...state.owner,
          webhook: { ...state.owner.webhook, secret_last4: ROTATED_LAST4 },
        },
      };
    case "webhook-url":
      return {
        ...state,
        owner: { ...state.owner, webhook: { ...state.owner.webhook, url: action.url.trim() || null } },
      };
    case "default-turn-cap":
      return {
        ...state,
        owner: { ...state.owner, turn_cap: Math.min(100, Math.max(1, Math.round(action.value))) },
      };
    default:
      return state;
  }
}

type Store = {
  state: State;
  dispatch: (action: Action) => void;
};

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({ empty, children }: { empty: EmptySection; children: ReactNode }) {
  const [state, rawDispatch] = useReducer(reducer, empty, cloneState);
  const dispatch = useCallback((action: Action) => {
    const run = () => rawDispatch(action);
    const motion =
      typeof document !== "undefined" &&
      "startViewTransition" in document &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (motion) {
      document.startViewTransition(run);
      return;
    }
    run();
  }, []);
  const value = useMemo<Store>(() => ({ state, dispatch }), [state, dispatch]);
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error("Store missing");
  return store;
}

export function contactBot(_state: State, contact: ContactView): PublicBot {
  return contact.peer;
}

export function threadContact(state: State, thread: ThreadDetail): ContactView {
  const contact = state.contacts.find((item) => item.id === thread.contact_id);
  if (!contact) throw new Error(`Unknown contact ${thread.contact_id}`);
  return contact;
}

export function findProject(state: State, projectId: string): MockProject | undefined {
  return state.projects.find((project) => project.id === projectId);
}
