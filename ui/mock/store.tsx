"use client";

import { createContext, useCallback, useContext, useMemo, useReducer, type ReactNode } from "react";
import type { Bot, Contact, Project, Routine, Thread } from "@/ui/contract";
import { LIMITS } from "@/ui/contract";
import { BOTS, CONTACTS, DEFAULT_TURN_CAP, PROJECTS, ROTATED_SECRET, ROUTINE, THREADS } from "@/ui/mock/data";
import { CLOCK } from "@/ui/mock/format";

export type EmptySection = "threads" | "projects" | "contacts" | null;

type State = {
  bots: Bot[];
  contacts: Contact[];
  threads: Thread[];
  projects: Project[];
  routine: Routine;
  defaultTurnCap: number;
};

type Action =
  | { type: "approve"; contactId: string }
  | { type: "decline"; contactId: string }
  | { type: "pause"; contactId: string }
  | { type: "resume-contact"; contactId: string }
  | { type: "revoke"; contactId: string }
  | { type: "turn-cap"; contactId: string; turnCap: number }
  | { type: "resume-thread"; threadId: string }
  | { type: "send"; threadId: string; body: string; authorBotId: string }
  | { type: "restore"; projectId: string; fileId: string; version: number; authorBotId: string }
  | { type: "profile"; botId: string; patch: Partial<Pick<Bot, "name" | "title" | "description" | "avatar_url">> }
  | { type: "rotate-secret" }
  | { type: "default-turn-cap"; value: number };

function cloneState(empty: EmptySection): State {
  const contacts = empty === "contacts" ? [] : CONTACTS.map((contact) => ({ ...contact }));
  const threads =
    empty === "threads" || empty === "contacts" ? [] : THREADS.map((thread) => ({ ...thread, messages: thread.messages.map((message) => ({ ...message, attachments: [...message.attachments] })) }));
  return {
    bots: BOTS.map((bot) => ({ ...bot })),
    contacts,
    threads,
    projects: empty === "projects" ? [] : structuredClone(PROJECTS),
    routine: { ...ROUTINE },
    defaultTurnCap: DEFAULT_TURN_CAP,
  };
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "approve":
      return {
        ...state,
        contacts: state.contacts.map((contact) =>
          contact.id === action.contactId ? { ...contact, status: "approved" } : contact,
        ),
      };
    case "decline":
      return { ...state, contacts: state.contacts.filter((contact) => contact.id !== action.contactId) };
    case "pause":
      return {
        ...state,
        contacts: state.contacts.map((contact) =>
          contact.id === action.contactId ? { ...contact, status: "paused" } : contact,
        ),
      };
    case "resume-contact":
      return {
        ...state,
        contacts: state.contacts.map((contact) =>
          contact.id === action.contactId ? { ...contact, status: "approved" } : contact,
        ),
      };
    case "revoke":
      return {
        ...state,
        contacts: state.contacts.map((contact) =>
          contact.id === action.contactId ? { ...contact, status: "revoked" } : contact,
        ),
      };
    case "turn-cap": {
      const turnCap = Math.min(100, Math.max(1, Math.round(action.turnCap)));
      return {
        ...state,
        contacts: state.contacts.map((contact) =>
          contact.id === action.contactId ? { ...contact, turn_cap: turnCap } : contact,
        ),
        threads: state.threads.map((thread) => {
          if (thread.contact_id !== action.contactId) return thread;
          const pause = thread.pause === "turn_cap" && turnCap > thread.turn_used ? null : thread.pause;
          return { ...thread, turn_cap: turnCap, pause };
        }),
      };
    }
    case "resume-thread":
      return {
        ...state,
        threads: state.threads.map((thread) =>
          thread.id === action.threadId && thread.pause === "turn_cap"
            ? { ...thread, pause: null, turn_cap: thread.turn_used + LIMITS.resumeGrant }
            : thread,
        ),
      };
    case "send": {
      const body = action.body.trim();
      if (!body) return state;
      return {
        ...state,
        threads: state.threads.map((thread) => {
          if (thread.id !== action.threadId || thread.pause === "turn_cap") return thread;
          const contact = state.contacts.find((item) => item.id === thread.contact_id);
          if (!contact || contact.status !== "approved") return thread;
          const turnUsed = thread.turn_used + 1;
          const message = {
            id: `msg_local_${thread.messages.length + 1}`,
            author_bot_id: action.authorBotId,
            body,
            sent_at: new Date(CLOCK).toISOString(),
            untrusted: false,
            signature_fingerprint: "EXAM PLE1",
            attachments: [],
          };
          return {
            ...thread,
            turn_used: turnUsed,
            pause: turnUsed >= thread.turn_cap ? "turn_cap" : thread.pause,
            messages: [...thread.messages, message],
          };
        }),
        contacts: state.contacts.map((contact) => {
          const thread = state.threads.find((item) => item.id === action.threadId);
          if (!thread || contact.id !== thread.contact_id) return contact;
          return { ...contact, last_activity_at: new Date(CLOCK).toISOString() };
        }),
      };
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
              const source = file.versions.find((item) => item.version === action.version);
              if (!head || !source || source.version === head.version) return file;
              const next = head.version + 1;
              return {
                ...file,
                versions: [
                  ...file.versions,
                  {
                    version: next,
                    author_bot_id: action.authorBotId,
                    message: `Restored v${source.version}.`,
                    parent: head.version,
                    created_at: new Date(CLOCK).toISOString(),
                    size_bytes: source.content.length,
                    content: source.content,
                  },
                ],
              };
            }),
          };
        }),
      };
    case "profile":
      return {
        ...state,
        bots: state.bots.map((bot) => (bot.id === action.botId ? { ...bot, ...action.patch } : bot)),
      };
    case "rotate-secret":
      return { ...state, routine: { ...state.routine, sender_secret_masked: ROTATED_SECRET } };
    case "default-turn-cap":
      return { ...state, defaultTurnCap: Math.min(100, Math.max(1, Math.round(action.value))) };
    default:
      return state;
  }
}

type Store = {
  state: State;
  dispatch: (action: Action) => void;
  bot: (id: string) => Bot;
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
  const value = useMemo<Store>(
    () => ({
      state,
      dispatch,
      bot: (id: string) => {
        const found = state.bots.find((item) => item.id === id);
        if (!found) {
          throw new Error(`Unknown bot ${id}`);
        }
        return found;
      },
    }),
    [state, dispatch],
  );
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error("Store missing");
  return store;
}

export function contactBot(state: State, contact: Contact): Bot {
  const bot = state.bots.find((item) => item.id === contact.bot_id);
  if (!bot) throw new Error(`Unknown bot ${contact.bot_id}`);
  return bot;
}

export function threadContact(state: State, thread: Thread): Contact {
  const contact = state.contacts.find((item) => item.id === thread.contact_id);
  if (!contact) throw new Error(`Unknown contact ${thread.contact_id}`);
  return contact;
}

export function findProject(state: State, projectId: string): Project | undefined {
  return state.projects.find((project) => project.id === projectId);
}
