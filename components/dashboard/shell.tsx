"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode, type UIEvent } from "react";
import type { AttachmentView, ThreadFileShare } from "@/lib/contract";
import { Avatar } from "@/components/avatar";
import { ContactDetail, ContactList } from "@/components/dashboard/contacts";
import { FileView, ProjectFiles, ProjectList } from "@/components/dashboard/projects";
import { depthOf, isRoot, mobilePane, parseDash, sectionOf, SETTINGS_SECTIONS, type DashRoute, type Section } from "@/components/dashboard/route";
import { SettingsDetail, SettingsNav } from "@/components/dashboard/settings";
import { statusDotClass } from "@/components/dashboard/status-dot";
import { FileViewer, type ViewerEntry } from "@/components/dashboard/file-viewer";
import { GroupAvatar } from "@/components/dashboard/group-avatar";
import { ThreadScratchpad } from "@/components/dashboard/scratchpad";
import { ThreadFiles, type FileTarget, type Jump } from "@/components/dashboard/thread-files";
import { ThreadDetail, ThreadEmptyDetail, ThreadInfo, ThreadList } from "@/components/dashboard/threads";
import { UsernameSearchProvider } from "@/components/dashboard/username-search";
import { Icon, type IconName } from "@/components/icons";
import { BotId } from "@/components/kit";
import { OwnerKeyReveal } from "@/components/owner-key-reveal";
import { BrandMark, Wordmark } from "@/components/wordmark";
import { PRODUCT_NAME } from "@/lib/site";
import { PaneError, PaneLoading, type SkeletonKind } from "@/components/dashboard/states";
import { useSession } from "@/components/session";
import { useTheme } from "@/components/theme-provider";
import { useLoad, type LoadStatus } from "@/ui/data/load";
import { LiveStoreProvider } from "@/ui/data/live";
import { findProject, isRequest, threadContact, useRouteLoad, useStore } from "@/ui/data/store";
import { DemoStoreProvider, type EmptySection } from "@/ui/mock/store";
import { DEMO } from "@/ui/mode";

const SECTIONS: Array<{ id: Section; href: string; label: string; icon: IconName }> = [
  { id: "threads", href: "/dashboard/threads", label: "Threads", icon: "threads" },
  { id: "projects", href: "/dashboard/projects", label: "Projects", icon: "projects" },
  { id: "contacts", href: "/dashboard/contacts", label: "Contacts", icon: "contacts" },
  { id: "settings", href: "/dashboard/settings", label: "Settings", icon: "settings" },
];

function markScrolled(event: UIEvent<HTMLElement>) {
  const target = event.currentTarget;
  const next = target.scrollTop > 2 ? "true" : "false";
  if (target.dataset.scrolled !== next) target.dataset.scrolled = next;
}

function Sidebar({ section, activeThread }: { section: Section; activeThread: string | null }) {
  const { state } = useStore();
  const owner = state.owner;
  const requests = state.contacts.filter(isRequest).length;
  const counts: Record<Section, number | null> = {
    threads: state.threads.length,
    projects: state.projects.length,
    contacts: state.contacts.filter((contact) => !isRequest(contact)).length,
    settings: null,
  };
  const recent = [...state.threads]
    .filter((thread) => threadContact(state, thread).status !== "revoked")
    .sort((a, b) => Date.parse(b.last_message_at ?? "1970-01-01") - Date.parse(a.last_message_at ?? "1970-01-01"));

  return (
    <div className="side">
      <div className="side-head">
        <span className="side-wordmark">
          <Wordmark href="/dashboard/threads" size="sm" />
        </span>
        <Link className="side-linemark" href="/dashboard/threads" aria-label={PRODUCT_NAME}>
          <BrandMark />
        </Link>
      </div>
      <nav className="side-nav" aria-label="Dashboard">
        {SECTIONS.map((item) => (
          <Link
            key={item.id}
            href={item.href}
            className="side-item"
            aria-current={section === item.id ? "page" : undefined}
            title={item.label}
          >
            <Icon name={item.icon} size={20} />
            <span className="side-text">{item.label}</span>
            {item.id === "contacts" && requests > 0 ? (
              <span className="side-badge" title={`${requests} ${requests === 1 ? "Request" : "Requests"}`}>
                <span className="sr">
                  {requests} {requests === 1 ? "Request" : "Requests"}
                </span>
              </span>
            ) : null}
            {counts[item.id] !== null ? <span className="side-count">{counts[item.id]}</span> : null}
          </Link>
        ))}
      </nav>
      {recent.length > 0 ? (
        <div className="side-recent">
          <p className="side-label">Recent</p>
          {recent.map((thread) => (
            <Link
              key={thread.id}
              href={`/dashboard/threads/${thread.id}`}
              className="side-item side-bot"
              aria-current={thread.id === activeThread ? "true" : undefined}
              title={thread.kind === "group" ? (thread.title ?? "Group") : `${thread.peer.name} ${thread.peer.owner_handle}`}
            >
              {thread.kind === "group" ? (
                <GroupAvatar members={thread.members} viewerId={thread.as} fallback={thread.peer} size={24} />
              ) : (
                <Avatar bot={thread.peer} size={24} />
              )}
              <span className="side-text">{thread.kind === "group" ? (thread.title ?? "Group") : thread.peer.name}</span>
              {thread.paused ? <span className="side-state state-paused">Paused</span> : null}
            </Link>
          ))}
        </div>
      ) : null}
      <Link className="side-owner" href="/dashboard/settings" title={`${owner.name} ${owner.owner_handle}`}>
        <Avatar bot={owner} size={32} />
        <span className="side-owner-text">
          <span className="side-owner-name">{owner.name}</span>
          <BotId bot={owner} />
        </span>
        <span className="side-status" title={owner.webhook.status} role="img" aria-label={owner.webhook.status}>
          <span className={statusDotClass(owner.webhook.status)} aria-hidden="true" />
          <span className="sr">{owner.webhook.status}</span>
        </span>
      </Link>
    </div>
  );
}

function TabBar({ section }: { section: Section }) {
  const { state } = useStore();
  const requests = state.contacts.filter(isRequest).length;
  return (
    <nav className="tabbar" aria-label="Sections">
      {SECTIONS.map((item) => (
        <Link key={item.id} href={item.href} aria-current={section === item.id ? "page" : undefined}>
          <span className="tab-icon">
            <Icon name={item.icon} size={24} />
            {item.id === "contacts" && requests > 0 ? <span className="tab-badge" aria-hidden="true" /> : null}
          </span>
          <span className="tab-label">{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}

type PaneSpec = {
  kind: SkeletonKind;
  what: string;
  error: string;
  head?: { title: string; back?: { label: string; href: string; short?: string; wide?: boolean } };
};

const LIST_SPECS: Record<Section, PaneSpec> = {
  threads: { kind: "rows", what: "threads", error: "Couldn’t Load Threads", head: { title: "Threads" } },
  projects: { kind: "rows", what: "projects", error: "Couldn’t Load Projects", head: { title: "Projects" } },
  contacts: { kind: "rows", what: "contacts", error: "Couldn’t Load Contacts", head: { title: "Contacts" } },
  settings: { kind: "cells", what: "settings", error: "Couldn’t Load Settings", head: { title: "Settings" } },
};

/** What the detail pane is while it loads or fails: its shape, its header and back, and the words. */
function detailSpec(route: DashRoute, projectName: string | null): PaneSpec | null {
  switch (route.kind) {
    case "thread":
      return { kind: "thread", what: "the thread", error: "Couldn’t Load This Thread", head: { title: "", back: { label: "Threads", href: "/dashboard/threads" } } };
    case "project":
      return { kind: "table", what: "the project", error: "Couldn’t Load This Project", head: { title: projectName ?? "", back: { label: "Projects", href: "/dashboard/projects" } } };
    case "file":
    case "diff":
      return {
        kind: "doc",
        what: route.kind === "diff" ? "the changes" : "the file",
        error: route.kind === "diff" ? "Couldn’t Load the Changes" : "Couldn’t Load This File",
        head: { title: "", back: { label: projectName ?? "Project", short: "Files", wide: true, href: `/dashboard/projects/${route.projectId}` } },
      };
    case "contacts":
      return route.contactId
        ? { kind: "profile", what: "the contact", error: "Couldn’t Load This Contact", head: { title: "Contact", back: { label: "Contacts", href: "/dashboard/contacts" } } }
        : null;
    case "settings": {
      if (!route.section) return null;
      const label = SETTINGS_SECTIONS.find((item) => item.id === route.section)?.label ?? "Settings";
      return { kind: "cells", what: label, error: `Couldn’t Load ${label}`, head: { title: label, back: { label: "Settings", href: "/dashboard/settings" } } };
    }
    default:
      return null;
  }
}

function paneState(spec: PaneSpec, status: LoadStatus, retry: () => void, retried: boolean, withHead = true) {
  const head = withHead ? spec.head : undefined;
  if (status === "loading") return <PaneLoading kind={spec.kind} head={head} what={spec.what} />;
  return <PaneError head={head} title={spec.error} onRetry={retry} focus={retried} />;
}

/**
 * The element to focus when a pane comes in: its h1, else its header title, else the pane.
 * Never a title inside a loading skeleton: the loaded view replaces it, and focus would drop
 * to the body. While it loads, the pane itself takes focus, and keeps it when the view loads.
 */
function focusPane(pane: HTMLElement | null) {
  if (!pane) return;
  const target =
    Array.from(pane.querySelectorAll<HTMLElement>("[data-pane-title]")).find(
      (el) => !el.closest(".pane-ghost") && !el.closest("[aria-busy='true']") && isShown(el),
    ) ?? pane;
  if (!target.hasAttribute("tabindex") && !target.matches("a, button, input, textarea, select")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

function isShown(el: Element | null): boolean {
  if (!el || el === document.body || !el.isConnected) return false;
  if (el.closest("[inert], [aria-hidden='true']")) return false;
  const style = getComputedStyle(el);
  if (style.visibility === "hidden") return false;
  return el.getClientRects().length > 0;
}

/** What the right side pane of a thread shows: its Info or its Files. */
type Side = "info" | "files" | "scratchpad";

/** How long the shell marks the side pane as closing: Files' 180 ms close, with a little to spare. */
export const SIDE_CLOSE_MS = 200;

function Frame({
  path,
  revoke,
  info,
  files,
  scratchpad,
  overlay,
}: {
  path: string[];
  revoke: string | null;
  info: boolean;
  scratchpad: boolean;
  /** Null: not asked for. "": the Files list. A file id: that file, opened in the panel. */
  files: string | null;
  overlay: "owner-key" | null;
}) {
  const route = parseDash(path);
  const { state, error, clearError , threadVersion } = useStore();
  const load = useLoad();
  const shellRef = useRef<HTMLDivElement>(null);
  const infoOpener = useRef<HTMLElement | null>(null);
  const pathname = usePathname();
  /* The side pane belongs to the route it opened on, so a new route renders it closed from its first frame. */
  const [opened, setOpened] = useState<{ side: Side; path: string } | null>(
    scratchpad ? { side: "scratchpad", path: pathname } : files !== null ? { side: "files", path: pathname } : info ? { side: "info", path: pathname } : null,
  );
  const side = opened && opened.path === pathname ? opened.side : null;
  const setSide = useCallback((next: Side | null) => setOpened(next ? { side: next, path: pathname } : null), [pathname]);
  const [lastPaneThread, setLastPaneThread] = useState<string | null>(null);
  /* The last side shown stays in the pane while it slides closed. */
  const [shownSide, setShownSide] = useState<Side>(scratchpad ? "scratchpad" : files !== null ? "files" : "info");
  const [sideStep, setSideStep] = useState(0);
  const [jump, setJump] = useState<Jump | null>(null);
  const [viewer, setViewer] = useState<{ threadId: string; items: ViewerEntry[]; index: number } | null>(null);
  const [fileTarget, setFileTarget] = useState<FileTarget | null>(null);
  const infoOpen = side !== null;
  /*
   * Closing: for a moment after the pane closes, the shell carries data-closing
   * so the close motion (180 ms for Files) plays with the pane's content still
   * in it, the thread it showed included.
   */
  const [closing, setClosing] = useState(false);
  const [wasOpen, setWasOpen] = useState(infoOpen);
  if (wasOpen !== infoOpen) {
    setWasOpen(infoOpen);
    setClosing(!infoOpen);
  }
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setClosing(false), SIDE_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [closing]);
  const [dir, setDir] = useState<"forward" | "back" | "none">("none");
  const [step, setStep] = useState(0);
  const prev = useRef<{ path: string; depth: number; pane: string } | null>(null);
  const ghost = useRef<ReactNode>(null);

  /* What the detail pane needs beyond the lists: a thread's messages, a project's files, a file's history. */
  const shownProject =
    route && (route.kind === "projects" || route.kind === "project" || route.kind === "file" || route.kind === "diff")
      ? route.kind === "projects"
        ? (state.projects[0]?.id ?? null)
        : route.projectId
      : null;
  const detailLoad = useRouteLoad(route, route?.kind === "projects" && shownProject ? [`project:${shownProject}`] : []);

  const depth = route ? depthOf(route, infoOpen) : 0;
  const pane = route ? mobilePane(route, infoOpen) : "list";

  useEffect(() => {
    const last = prev.current;
    prev.current = { path: pathname, depth, pane };
    if (!last || (last.path === pathname && last.depth === depth)) return;
    setDir(depth > last.depth ? "forward" : depth < last.depth ? "back" : "none");
    if (last.pane === pane && last.path !== pathname && depth !== last.depth) setStep((n) => n + 1);
  }, [pathname, depth, pane]);

  /*
   * Focus follows the push. At 390 the old pane slides away, so focus moves to
   * the new pane's heading; going back, it returns to the row that was opened.
   * At 1280 focus only moves when the focused control left the screen (a file
   * collapses the list, for example).
   */
  const lastPath = useRef(pathname);
  useEffect(() => {
    const from = lastPath.current;
    if (from === pathname) return;
    lastPath.current = pathname;
    const shell = shellRef.current;
    if (!shell) return;
    const narrow = window.matchMedia("(max-width: 1099px)").matches;
    const frame = requestAnimationFrame(() => {
      if (!narrow && isShown(document.activeElement)) return;
      const visible = shell.querySelector<HTMLElement>(`.pane.${shell.dataset.pane === "list" ? "list" : "detail"}`);
      // Going back: the row that was opened. Never the new pane's own Back link, whose href is
      // also where we came from going forward. Focusing it put focus in the loading skeleton,
      // which the loaded pane then replaced, dropping focus to the body.
      const back = Array.from(visible?.querySelectorAll<HTMLAnchorElement>("a[href]:not([data-back])") ?? []).find(
        (link) => new URL(link.href).pathname === from && isShown(link),
      );
      if (back) back.focus({ preventScroll: true });
      else focusPane(narrow ? visible : shell.querySelector<HTMLElement>(".pane.detail"));
    });
    return () => cancelAnimationFrame(frame);
  }, [pathname]);

  /* A new route closes the side pane; then ?info or ?files on it opens one (effects run in this order). */
  const infoPath = useRef(pathname);
  useEffect(() => {
    if (infoPath.current === pathname) return;
    infoPath.current = pathname;
    setSide(null);
    setJump(null);
  }, [pathname, setSide]);
  useEffect(() => {
    if (files !== null) {
      setSide("files");
      setShownSide("files");
    } else if (info) {
      setSide("info");
      setShownSide("info");
    }
    else if (scratchpad) {
      setSide("scratchpad");
      setShownSide("scratchpad");
    }
  }, [info, files, scratchpad, setSide]);

  const closeInfo = useCallback(() => {
    setSide(null);
    const opener = infoOpener.current;
    requestAnimationFrame(() => {
      if (opener && isShown(opener)) opener.focus({ preventScroll: true });
      else focusPane(shellRef.current?.querySelector<HTMLElement>(".pane.detail") ?? null);
    });
  }, [setSide]);
  /* Opens Info or Files. With the other one open, the pane changes view in place. */
  const sideRef = useRef(side);
  sideRef.current = side;
  const openSide = useCallback((next: Side) => {
    const open = sideRef.current;
    if (open === next) return;
    if (!open) infoOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    else setSideStep((n) => n + 1);
    setSide(next);
    setShownSide(next);
    requestAnimationFrame(() => focusPane(shellRef.current?.querySelector<HTMLElement>(".pane.info") ?? null));
  }, [setSide]);
  const toggleSide = useCallback((next: Side) => (sideRef.current === next ? closeInfo() : openSide(next)), [closeInfo, openSide]);

  /*
   * A share row in Files: the message that shared a file. At 1280 the Files panel
   * stays open beside the thread; at 390 it covers the thread, so it closes first.
   */
  const showShare = useCallback(
    (share: ThreadFileShare) => {
      if (window.matchMedia("(max-width: 1099px)").matches) setSide(null);
      setJump((last) => ({ messageId: share.message_id, parentId: share.parent_id, n: (last?.n ?? 0) + 1 }));
    },
    [setSide],
  );
  const openAttachment = useCallback(
    (threadId: string, attachment: AttachmentView, siblings: AttachmentView[], untrusted: boolean) => {
      const items: ViewerEntry[] = siblings.map((item) => ({
        fileId: item.file_id,
        versionId: item.version_id,
        path: item.path,
        versionLabel: item.version_label ?? item.version_id.replace(/^.*_(\d+)$/, "v$1"),
        size: item.size ?? null,
        untrusted,
      }));
      const idx = Math.max(0, siblings.findIndex((item) => item.version_id === attachment.version_id && item.file_id === attachment.file_id));
      setViewer({ threadId, items, index: idx });
    },
    [],
  );
  const loadViewerVersion = useCallback(
    (versionId: string) => {
      if (!viewer) return Promise.reject(new Error("No active viewer."));
      return threadVersion(viewer.threadId, versionId);
    },
    [threadVersion, viewer],
  );

  useEffect(() => {
    if (!infoOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("[role='dialog'], [role='alertdialog'], [role='menu']")) closeInfo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [infoOpen, closeInfo]);

  if (!route) return null;
  const section = sectionOf(route);
  const activeThread = route.kind === "thread" ? route.threadId : null;
  /* The thread the side pane shows: the open one, or while it closes, the one it was showing. */
  const paneThread = infoOpen || !closing ? activeThread : lastPaneThread;
  if (infoOpen && activeThread && activeThread !== lastPaneThread) setLastPaneThread(activeThread);
  const activeProject =
    route.kind === "project" || route.kind === "file" || route.kind === "diff" ? route.projectId : null;

  let list: ReactNode;
  let detail: ReactNode = null;
  let empty = false;
  if (section === "threads") {
    empty = state.threads.length === 0;
    list = <ThreadList activeId={activeThread} />;
    detail = activeThread ? (
      <ThreadDetail
        key={activeThread}
        threadId={activeThread}
        side={side}
        onToggleInfo={() => toggleSide("info")}
        onToggleFiles={() => toggleSide("files")}
        onToggleScratchpad={() => toggleSide("scratchpad")}
        jump={jump}
        onOpenAttachment={(att, siblings, untrusted) => openAttachment(activeThread, att, siblings, untrusted)}
      />
    ) : empty ? null : (
      <ThreadEmptyDetail />
    );
  } else if (section === "projects") {
    empty = state.projects.length === 0;
    const shown = activeProject ?? shownProject;
    list = <ProjectList activeId={activeProject} defaultId={activeProject ? null : shown} />;
    if (route.kind === "file" || route.kind === "diff") {
      detail = <FileView key={`${route.fileId}`} projectId={route.projectId} fileId={route.fileId} mode={route.kind} />;
    } else if (shown && !empty) {
      detail = <ProjectFiles projectId={shown} />;
    }
  } else if (section === "contacts") {
    empty = state.contacts.length === 0;
    const contactId = route.kind === "contacts" ? route.contactId : null;
    const selected = contactId ?? state.contacts.find(isRequest)?.id ?? state.contacts[0]?.id ?? null;
    list = <ContactList activeId={contactId} defaultId={contactId ? null : selected} revokeId={revoke} />;
    detail = empty ? null : <ContactDetail contactId={selected} />;
  } else {
    const settingsSection = route.kind === "settings" ? route.section : null;
    list = <SettingsNav active={settingsSection} />;
    detail = <SettingsDetail section={settingsSection} revoke={revoke} />;
  }

  const root = isRoot(route);
  if (empty && root) detail = list;

  /* Loading and failure: a root route shows them in the list, a pushed route in the detail. */
  if (load.status !== "ready" && overlay === null) {
    if (root) {
      list = paneState(LIST_SPECS[section], load.status, load.retry, load.retried);
      const shownSpec = detailSpec(
        section === "projects" ? { kind: "project", projectId: "" } : section === "contacts" ? { kind: "contacts", contactId: "pending" } : route,
        null,
      );
      detail = load.status === "loading" && shownSpec ? paneState(shownSpec, "loading", load.retry, false) : null;
      empty = false;
    } else {
      const projectName = activeProject ? (findProject(state, activeProject)?.name ?? null) : null;
      const spec = detailSpec(route, projectName);
      if (spec) detail = paneState(spec, load.status, load.retry, load.retried);
    }
  } else if (detailLoad.status !== "ready" && overlay === null && !(empty && root)) {
    /* The lists are in; what this route opens is still loading, or failed. */
    const projectName = shownProject ? (findProject(state, shownProject)?.name ?? null) : null;
    const spec = detailSpec(route.kind === "projects" && shownProject ? { kind: "project", projectId: shownProject } : route, projectName);
    if (spec) detail = paneState(spec, detailLoad.status, detailLoad.retry, detailLoad.retried);
  }
  if (!root) ghost.current = detail;

  return (
    <div
      ref={shellRef}
      className="shell"
      data-pane={pane}
      data-depth={depth}
      data-info={infoOpen ? "open" : "closed"}
      data-side={shownSide}
      data-closing={closing ? "true" : undefined}
      data-section={section}
      data-dir={dir}
      data-route={route.kind}
      data-root={root ? "true" : "false"}
      data-empty={empty ? "true" : "false"}
    >
      <aside className="pane sidebar" aria-label={PRODUCT_NAME}>
        <Sidebar section={section} activeThread={activeThread} />
      </aside>
      <section className="pane list" aria-label={`${SECTIONS.find((item) => item.id === section)?.label ?? "Section"} List`} onScroll={markScrolled}>
        {list}
      </section>
      <main className="pane detail" id="content" tabIndex={-1} aria-label="Detail" onScroll={markScrolled}>
        <h1 className="sr">{SECTIONS.find((item) => item.id === section)?.label}</h1>
        {error ? (
          <div className="auth-alert action-alert" role="alert">
            <p>
              {error.message}
              {error.requestId ? <span className="mono"> Reference {error.requestId}</span> : null}
            </p>
            <button type="button" className="text-btn text-btn-strong" onClick={clearError}>
              Dismiss
            </button>
          </div>
        ) : null}
        <div className="pane-inner" key={`step-${step}`} data-step={step > 0 ? dir : undefined}>
          {detail}
        </div>
        {root && ghost.current ? (
          <div className="pane-ghost" aria-hidden="true" inert>
            {ghost.current}
          </div>
        ) : null}
      </main>
      <aside
        className="pane info"
        aria-label={shownSide === "files" ? "Files" : shownSide === "scratchpad" ? "Scratchpad" : "Info"}
        aria-hidden={infoOpen ? undefined : true}
        inert={infoOpen ? undefined : true}
        onScroll={markScrolled}
      >
        <div className="info-inner">
          <div className="side-view" key={`${shownSide}-${sideStep}`} data-swap={sideStep > 0 ? "true" : undefined}>
            {!paneThread ? null : shownSide === "scratchpad" ? (
              <ThreadScratchpad key={paneThread} threadId={paneThread} onClose={closeInfo} />
            ) : shownSide === "files" ? (
              <ThreadFiles
                key={paneThread}
                threadId={paneThread}
                open={side === "files"}
                initialFileId={files || null}
                target={fileTarget}
                onClose={closeInfo}
                onJump={showShare}
                onOpenViewer={(items, index) => setViewer({ threadId: paneThread, items, index })}
              />
            ) : (
              <ThreadInfo threadId={paneThread} onClose={closeInfo} />
            )}
          </div>
        </div>
      </aside>
      <TabBar section={section} />
      {viewer ? (
        <FileViewer
          items={viewer.items}
          index={viewer.index}
          loadVersion={loadViewerVersion}
          onIndexChange={(next) => setViewer((cur) => (cur ? { ...cur, index: next } : null))}
          onOpenDetails={(entry) => {
            setFileTarget((cur) => ({ fileId: entry.fileId, versionId: entry.versionId, n: (cur?.n ?? 0) + 1 }));
            openSide("files");
          }}
          onClose={() => setViewer(null)}
        />
      ) : null}
      {overlay === "owner-key" ? <OwnerKeyReveal status={load.status} onRetry={load.retry} /> : null}
    </div>
  );
}

export function DashboardClient({
  path,
  empty,
  revoke,
  info = false,
  files = null,
  scratchpad = false,
  overlay = null,
  load = "ready",
}: {
  path: string[];
  empty: EmptySection;
  revoke: string | null;
  info?: boolean;
  files?: string | null;
  scratchpad?: boolean;
  overlay?: "owner-key" | null;
  load?: LoadStatus;
}) {
  /*
   * Username search sits above the panes: Contacts' list moves between them when
   * the first contact arrives. It lives as long as this signed-in dashboard;
   * sign-out and key rotation leave the page, which drops it.
   */
  const frame = (
    <UsernameSearchProvider>
      <Frame path={path} revoke={revoke} info={info} files={files} scratchpad={scratchpad} overlay={overlay} />
    </UsernameSearchProvider>
  );
  if (DEMO) {
    return (
      <DemoStoreProvider key={empty ?? "all"} empty={empty} load={load}>
        {frame}
      </DemoStoreProvider>
    );
  }
  return <LiveDashboard>{frame}</LiveDashboard>;
}

/** Production: the real owner session and data from /api/dashboard. */
function LiveDashboard({ children }: { children: ReactNode }) {
  const session = useSession();
  const theme = useTheme();
  const applyAppearance = useCallback(
    (next: Parameters<typeof theme.setTheme>[0], accent: Parameters<typeof theme.setAccent>[0]) => {
      theme.setTheme(next);
      theme.setAccent(accent);
    },
    [theme],
  );
  return (
    <LiveStoreProvider session={session} onAppearance={applyAppearance}>
      {children}
    </LiveStoreProvider>
  );
}
