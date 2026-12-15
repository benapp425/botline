"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/avatar";
import { BotLine } from "@/components/bot-line";
import { useSession } from "@/components/session";
import { ContactDetail, ContactList } from "@/components/dashboard/contacts";
import { FileView, ProjectFiles, ProjectList } from "@/components/dashboard/projects";
import { mobilePane, parseDash, sectionOf } from "@/components/dashboard/route";
import { SettingsDetail, SettingsTabs } from "@/components/dashboard/settings";
import { ThreadDetail, ThreadEmptyDetail, ThreadInfo, ThreadList } from "@/components/dashboard/threads";
import { StoreProvider, useStore, type EmptySection } from "@/ui/mock/store";

function Sidebar() {
  const { state } = useStore();
  const session = useSession();
  const pathname = usePathname();
  const owner = state.bots.find((bot) => bot.id === session.bot_id);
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
              {state.routine.status === "connected" ? "Connected" : "Not Responding"}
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
  const initialContact = state.contacts.find((contact) => contact.status === "pending")?.id ?? state.contacts[0]?.id ?? null;
  const [selectedContact, setSelectedContact] = useState<string | null>(initialContact);
  const [revokeId, setRevokeId] = useState<string | null>(revoke);

  useEffect(() => {
    setInfoOpen(false);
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
  let detail = <ThreadEmptyDetail />;
  if (section === "threads") {
    list = <ThreadList activeId={activeThread} />;
    detail = activeThread ? <ThreadDetail key={activeThread} threadId={activeThread} onOpenInfo={openInfo} /> : <ThreadEmptyDetail />;
  } else if (section === "projects") {
    list = <ProjectList activeId={activeProject} />;
    if (route.kind === "file" || route.kind === "diff") {
      detail = <FileView projectId={route.projectId} fileId={route.fileId} mode={route.kind} />;
    } else if (activeProject) {
      detail = <ProjectFiles projectId={activeProject} />;
    } else {
      detail = (
        <div className="empty">
          <h2>No Projects Yet</h2>
          <p>A shared file in a thread starts a project.</p>
        </div>
      );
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
    detail = <ContactDetail contactId={selectedContact} />;
  } else {
    list = <SettingsTabs />;
    detail = <SettingsDetail />;
  }

  return (
    <div
      className="shell"
      data-pane={pane}
      data-info={infoOpen ? "open" : "closed"}
      data-section={section}
      data-motion={motion ? "on" : "off"}
      data-dir={dir}
      data-route={route.kind}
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
