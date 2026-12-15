"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { BotLine } from "@/components/bot-line";
import { ContactDetail, ContactList } from "@/components/dashboard/contacts";
import { FileView, ProjectFiles, ProjectList } from "@/components/dashboard/projects";
import { isRoot, mobilePane, parseDash, sectionOf } from "@/components/dashboard/route";
import { SettingsDetail, SettingsTabs } from "@/components/dashboard/settings";
import { ThreadDetail, ThreadEmptyDetail, ThreadInfo, ThreadList } from "@/components/dashboard/threads";
import { StoreProvider, useStore, type EmptySection } from "@/ui/mock/store";

function Sidebar() {
  const { state } = useStore();
  const pathname = usePathname();
  const owner = state.owner;
  const section = pathname.includes("/projects")
    ? "projects"
    : pathname.includes("/contacts")
      ? "contacts"
      : pathname.includes("/settings")
        ? "settings"
        : "threads";
  const items = [
    { id: "threads", href: "/dashboard/threads", label: "Threads", count: state.threads.length },
    { id: "projects", href: "/dashboard/projects", label: "Projects", count: state.projects.length },
    { id: "contacts", href: "/dashboard/contacts", label: "Contacts", count: state.contacts.length },
    { id: "settings", href: "/dashboard/settings", label: "Settings", count: null },
  ] as const;

  return (
    <div>
      <div className="pane-head">
        <Link className="wordmark" href="/dashboard/threads">
          Botline
        </Link>
      </div>
      {owner ? (
        <div className="identity">
          <Avatar bot={owner} size={40} />
          <div>
            <BotLine bot={owner} />
            <p className="connected">
              <span className="live-dot" aria-hidden="true" />
              {state.owner.webhook.status === "Connected" ? "Connected" : state.owner.webhook.status}
            </p>
          </div>
        </div>
      ) : null}
      <nav className="nav-list" aria-label="Dashboard">
        {items.map((item) => (
          <Link key={item.id} href={item.href} className="nav-link" aria-current={section === item.id ? "page" : undefined}>
            <span>{item.label}</span>
            {item.count !== null ? <span className="nav-count">{item.count}</span> : null}
          </Link>
        ))}
      </nav>
    </div>
  );
}

function Frame({ path, revoke }: { path: string[]; revoke: string | null }) {
  const route = parseDash(path);
  const { state } = useStore();
  const pathname = usePathname();
  const [infoOpen, setInfoOpen] = useState(false);
  const [motion, setMotion] = useState(false);
  const [dir, setDir] = useState<"forward" | "back">("forward");
  const prevPath = useRef(pathname);
  const initialContact = state.contacts.find((contact) => contact.status === "pending")?.id ?? state.contacts[0]?.id ?? null;
  const [selectedContact, setSelectedContact] = useState<string | null>(initialContact);
  const [revokeId, setRevokeId] = useState<string | null>(revoke);

  useEffect(() => {
    setInfoOpen(false);
    if (prevPath.current === pathname) return;
    setDir(prevPath.current.startsWith(pathname) ? "back" : "forward");
    setMotion(true);
    prevPath.current = pathname;
  }, [pathname]);

  useEffect(() => {
    setRevokeId(revoke);
  }, [revoke]);

  if (!route) return null;
  const section = sectionOf(route);
  const pane = mobilePane(route, infoOpen);
  const activeThread = route.kind === "thread" ? route.threadId : null;
  const activeProject =
    route.kind === "project" || route.kind === "file" || route.kind === "diff" ? route.projectId : state.projects[0]?.id ?? null;

  const openInfo = () => {
    setDir("forward");
    setMotion(true);
    setInfoOpen(true);
  };
  const closeInfo = () => {
    setDir("back");
    setMotion(true);
    setInfoOpen(false);
  };

  let list = <ThreadList activeId={activeThread} />;
  let detail: ReactNode = state.threads.length === 0 ? null : <ThreadEmptyDetail />;
  if (section === "threads") {
    list = <ThreadList activeId={activeThread} />;
    detail = activeThread ? (
      <ThreadDetail key={activeThread} threadId={activeThread} onOpenInfo={openInfo} />
    ) : state.threads.length === 0 ? null : (
      <ThreadEmptyDetail />
    );
  } else if (section === "projects") {
    list = <ProjectList activeId={activeProject} />;
    if (route.kind === "file" || route.kind === "diff") {
      detail = <FileView projectId={route.projectId} fileId={route.fileId} mode={route.kind} />;
    } else if (activeProject && state.projects.length > 0) {
      detail = <ProjectFiles projectId={activeProject} />;
    } else {
      detail = null;
    }
  } else if (section === "contacts") {
    list = (
      <ContactList
        activeId={selectedContact}
        onSelect={setSelectedContact}
        revokeId={revokeId}
        setRevokeId={setRevokeId}
      />
    );
    detail = state.contacts.length === 0 ? null : <ContactDetail contactId={selectedContact} />;
  } else {
    list = <SettingsTabs />;
    detail = <SettingsDetail />;
  }

  const tabs = [
    { id: "threads", href: "/dashboard/threads", label: "Threads" },
    { id: "projects", href: "/dashboard/projects", label: "Projects" },
    { id: "contacts", href: "/dashboard/contacts", label: "Contacts" },
    { id: "settings", href: "/dashboard/settings", label: "Settings" },
  ] as const;

  return (
    <div
      className="shell"
      data-pane={pane}
      data-info={infoOpen ? "open" : "closed"}
      data-section={section}
      data-motion={motion ? "on" : "off"}
      data-dir={dir}
      data-route={route.kind}
      data-root={isRoot(route) ? "true" : "false"}
    >
      <aside className="pane sidebar">
        <Sidebar />
      </aside>
      <section className="pane list">{list}</section>
      <section className="pane detail" id={section === "settings" ? undefined : "content"}>
        {detail}
      </section>
      <aside className="pane info" aria-hidden={infoOpen ? undefined : true} inert={infoOpen ? undefined : true}>
        {activeThread ? <ThreadInfo threadId={activeThread} onClose={closeInfo} /> : null}
      </aside>
      <nav className="tabbar" aria-label="Sections">
        {tabs.map((item) => (
          <Link key={item.id} href={item.href} aria-current={section === item.id ? "page" : undefined}>
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

export function DashboardClient({
  path,
  empty,
  revoke,
}: {
  path: string[];
  empty: EmptySection;
  revoke: string | null;
}) {
  return (
    <StoreProvider key={empty ?? "all"} empty={empty}>
      <Frame path={path} revoke={revoke} />
    </StoreProvider>
  );
}
