"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode, type UIEvent } from "react";
import { Avatar } from "@/components/avatar";
import { ContactDetail, ContactList } from "@/components/dashboard/contacts";
import { FileView, ProjectFiles, ProjectList } from "@/components/dashboard/projects";
import { depthOf, isRoot, mobilePane, parseDash, sectionOf, type Section } from "@/components/dashboard/route";
import { SettingsDetail, SettingsNav } from "@/components/dashboard/settings";
import { ThreadDetail, ThreadEmptyDetail, ThreadInfo, ThreadList } from "@/components/dashboard/threads";
import { Icon, type IconName } from "@/components/icons";
import { BotId } from "@/components/kit";
import { OwnerKeyReveal } from "@/components/owner-key-reveal";
import { LineMark, Wordmark } from "@/components/wordmark";
import { StoreProvider, useStore, type EmptySection } from "@/ui/mock/store";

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
  const requests = state.contacts.filter((contact) => contact.status === "pending").length;
  const counts: Record<Section, number | null> = {
    threads: state.threads.length,
    projects: state.projects.length,
    contacts: state.contacts.filter((contact) => contact.status !== "pending").length,
    settings: null,
  };
  const recent = [...state.threads]
    .filter((thread) => state.contacts.find((contact) => contact.id === thread.contact_id)?.status !== "revoked")
    .sort((a, b) => Date.parse(b.last_message_at ?? "1970-01-01") - Date.parse(a.last_message_at ?? "1970-01-01"));

  return (
    <div className="side">
      <div className="side-head">
        <span className="side-wordmark">
          <Wordmark href="/dashboard/threads" size="sm" />
        </span>
        <Link className="side-linemark" href="/dashboard/threads" aria-label="Botline">
          <LineMark />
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
              title={`${thread.peer.name} ${thread.peer.owner_handle}`}
            >
              <Avatar bot={thread.peer} size={24} />
              <span className="side-text">{thread.peer.name}</span>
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
        <span className="side-status" title={owner.webhook.status}>
          <span className={owner.webhook.status === "Connected" ? "live-dot" : "live-dot is-off"} aria-hidden="true" />
          <span className="sr">{owner.webhook.status}</span>
        </span>
      </Link>
    </div>
  );
}

function TabBar({ section }: { section: Section }) {
  const { state } = useStore();
  const requests = state.contacts.filter((contact) => contact.status === "pending").length;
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

function Frame({
  path,
  revoke,
  info,
  overlay,
}: {
  path: string[];
  revoke: string | null;
  info: boolean;
  overlay: "owner-key" | null;
}) {
  const route = parseDash(path);
  const { state } = useStore();
  const pathname = usePathname();
  const [infoOpen, setInfoOpen] = useState(info);
  const [dir, setDir] = useState<"forward" | "back" | "none">("none");
  const [step, setStep] = useState(0);
  const prev = useRef<{ path: string; depth: number; pane: string } | null>(null);
  const ghost = useRef<ReactNode>(null);

  const depth = route ? depthOf(route, infoOpen) : 0;
  const pane = route ? mobilePane(route, infoOpen) : "list";

  useEffect(() => {
    const last = prev.current;
    prev.current = { path: pathname, depth, pane };
    if (!last || (last.path === pathname && last.depth === depth)) return;
    setDir(depth > last.depth ? "forward" : depth < last.depth ? "back" : "none");
    if (last.pane === pane && last.path !== pathname && depth !== last.depth) setStep((n) => n + 1);
  }, [pathname, depth, pane]);

  useEffect(() => {
    if (info) setInfoOpen(true);
  }, [info]);
  const infoPath = useRef(pathname);
  useEffect(() => {
    if (infoPath.current === pathname) return;
    infoPath.current = pathname;
    setInfoOpen(false);
  }, [pathname]);

  const closeInfo = useCallback(() => setInfoOpen(false), []);

  useEffect(() => {
    if (!infoOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("[role='dialog']")) setInfoOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [infoOpen]);

  if (!route) return null;
  const section = sectionOf(route);
  const activeThread = route.kind === "thread" ? route.threadId : null;
  const activeProject =
    route.kind === "project" || route.kind === "file" || route.kind === "diff" ? route.projectId : null;

  let list: ReactNode;
  let detail: ReactNode = null;
  let empty = false;
  if (section === "threads") {
    empty = state.threads.length === 0;
    list = <ThreadList activeId={activeThread} />;
    detail = activeThread ? (
      <ThreadDetail key={activeThread} threadId={activeThread} infoOpen={infoOpen} onToggleInfo={() => setInfoOpen((v) => !v)} />
    ) : empty ? null : (
      <ThreadEmptyDetail />
    );
  } else if (section === "projects") {
    empty = state.projects.length === 0;
    const shown = activeProject ?? state.projects[0]?.id ?? null;
    list = <ProjectList activeId={activeProject} defaultId={activeProject ? null : shown} />;
    if (route.kind === "file" || route.kind === "diff") {
      detail = <FileView key={`${route.fileId}`} projectId={route.projectId} fileId={route.fileId} mode={route.kind} />;
    } else if (shown && !empty) {
      detail = <ProjectFiles projectId={shown} />;
    }
  } else if (section === "contacts") {
    empty = state.contacts.length === 0;
    const contactId = route.kind === "contacts" ? route.contactId : null;
    const selected =
      contactId ?? state.contacts.find((contact) => contact.status === "pending")?.id ?? state.contacts[0]?.id ?? null;
    list = <ContactList activeId={contactId} defaultId={contactId ? null : selected} revokeId={revoke} />;
    detail = empty ? null : <ContactDetail contactId={selected} />;
  } else {
    const settingsSection = route.kind === "settings" ? route.section : null;
    list = <SettingsNav active={settingsSection} />;
    detail = <SettingsDetail section={settingsSection} revoke={revoke} />;
  }

  const root = isRoot(route);
  if (!root) ghost.current = detail;

  return (
    <div
      className="shell"
      data-pane={pane}
      data-depth={depth}
      data-info={infoOpen ? "open" : "closed"}
      data-section={section}
      data-dir={dir}
      data-route={route.kind}
      data-root={root ? "true" : "false"}
      data-empty={empty ? "true" : "false"}
    >
      <aside className="pane sidebar" aria-label="Botline">
        <Sidebar section={section} activeThread={activeThread} />
      </aside>
      <section className="pane list" aria-label="List" onScroll={markScrolled}>
        {list}
      </section>
      <section className="pane detail" id="content" aria-label="Detail" onScroll={markScrolled}>
        <div className="pane-inner" key={`step-${step}`} data-step={step > 0 ? dir : undefined}>
          {detail}
        </div>
        {root && ghost.current ? (
          <div className="pane-ghost" aria-hidden="true" inert>
            {ghost.current}
          </div>
        ) : null}
      </section>
      <aside
        className="pane info"
        aria-label="Info"
        aria-hidden={infoOpen ? undefined : true}
        inert={infoOpen ? undefined : true}
        onScroll={markScrolled}
      >
        <div className="info-inner">{activeThread ? <ThreadInfo threadId={activeThread} onClose={closeInfo} /> : null}</div>
      </aside>
      <TabBar section={section} />
      {overlay === "owner-key" ? <OwnerKeyReveal /> : null}
    </div>
  );
}

export function DashboardClient({
  path,
  empty,
  revoke,
  info = false,
  overlay = null,
}: {
  path: string[];
  empty: EmptySection;
  revoke: string | null;
  info?: boolean;
  overlay?: "owner-key" | null;
}) {
  return (
    <StoreProvider key={empty ?? "all"} empty={empty}>
      <Frame path={path} revoke={revoke} info={info} overlay={overlay} />
    </StoreProvider>
  );
}
