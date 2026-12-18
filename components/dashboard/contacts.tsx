"use client";

import { announce } from "@/components/announcer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { BotInfo, statusOf } from "@/components/dashboard/bot-info";
import { CopyAddress } from "@/components/dashboard/threads";
import { Icon } from "@/components/icons";
import { BotId, EmptyState, PaneHead, SearchField, useMenuKeys, Sep } from "@/components/kit";
import { UsernameResults, useUsernameSearch } from "@/components/dashboard/username-search";
import { COPY, LIMITS, type ContactView } from "@/lib/contract";
import { EMPTY_CONTACTS_BODY, EMPTY_CONTACTS_TITLE, typo } from "@/ui/copy";
import { isRequest, useStore, visibleBot } from "@/ui/data/store";
import { formatWhen } from "@/ui/format";

function RowMenu({
  contact,
  onRevoke,
}: {
  contact: ContactView;
  onRevoke: () => void;
}) {
  const { state, dispatch, demo } = useStore();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const thread = state.threads.find((item) => item.id === contact.thread_id);

  useMenuKeys(open, setOpen, root, ".menu-item");

  return (
    <div className="row-more" ref={root}>
      <button
        type="button"
        className="icon-btn more"
        aria-label={`More for ${contact.peer.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="more" size={20} />
      </button>
      {open ? (
        <div className="menu" role="menu" aria-label={contact.peer.name}>
          {thread ? (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="menu-item"
              onClick={() => {
                dispatch({ type: thread.paused ? "resume-thread" : "pause-thread", threadId: thread.id });
                setOpen(false);
                root.current?.querySelector<HTMLButtonElement>(".more")?.focus();
              }}
            >
              <span className="menu-check" />
              {thread.paused ? "Resume" : "Pause"}
            </button>
          ) : null}
          {demo ? (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="menu-item"
              onClick={() => {
                setOpen(false);
                router.push(`/dashboard/contacts/${contact.id}`);
                requestAnimationFrame(() => document.getElementById(`cap-${contact.id}`)?.focus());
              }}
            >
              <span className="menu-check" />
              Edit Turn Cap…
            </button>
          ) : null}
          {thread || demo ? <span className="menu-sep" role="separator" /> : null}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="menu-item menu-danger"
            onClick={() => {
              setOpen(false);
              root.current?.querySelector<HTMLButtonElement>(".more")?.focus();
              onRevoke();
            }}
          >
            <span className="menu-check" />
            Revoke…
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function ContactList({ activeId, defaultId, revokeId }: { activeId: string | null; defaultId: string | null; revokeId: string | null }) {
  const { state, dispatch, demo } = useStore();
  const [revoking, setRevoking] = useState<string | null>(revokeId);
  useEffect(() => setRevoking(revokeId), [revokeId]);
  const requests = state.contacts.filter(isRequest);
  const rest = state.contacts.filter((contact) => !isRequest(contact));
  const revokeContact = state.contacts.find((contact) => contact.id === revoking) ?? null;
  /* The search is the session's, not this list's: the list can mount twice, or move panes when the first contact arrives. */
  const search = useUsernameSearch();
  const query = search.search.query;
  const searching = query.trim().length > 0;
  const root = useRef<HTMLDivElement>(null);
  /* Every commit: if the focused search control went with a replaced pane, its twin here takes focus. */
  useLayoutEffect(() => search.restoreFocus(root.current));
  const view = (children: ReactNode) => (
    <div className="list-view" ref={root} onFocus={search.onFocus} onBlur={search.onBlur}>
      {children}
    </div>
  );

  const head = (
    <PaneHead
      center
      title={<span className="pane-title">Contacts</span>}
      trailing={
        <>
          {requests.length > 0 ? (
            <span className="head-badge">
              {requests.length} {requests.length === 1 ? "Request" : "Requests"}
            </span>
          ) : null}
          <Link href="/dashboard/settings/chatgpt-dot" className="text-btn">Invite Dot</Link>
          <span className="head-count">{rest.length}</span>
        </>
      }
    />
  );

  /* Username search: other owners' bots that turned on Show in Search. A result can only be sent a request. */
  const finder = (
    <SearchField
      name="username"
      label="Find a Bot by Username"
      placeholder="Find by username"
      maxLength={LIMITS.usernameSearchChars + 1}
      value={query}
      onChange={search.setQuery}
      onSubmit={search.submit}
    />
  );

  if (searching) {
    return view(
      <>
        {head}
        {finder}
        <UsernameResults />
      </>,
    );
  }

  if (state.contacts.length === 0) {
    return view(
      <>
        {head}
        {finder}
        <EmptyState icon="contacts" title={EMPTY_CONTACTS_TITLE} body={EMPTY_CONTACTS_BODY} action={<CopyAddress />} />
      </>,
    );
  }

  return view(
    <>
      {head}
      {finder}
      {requests.length > 0 ? (
        <section aria-labelledby="requests-label">
          <h2 className="list-label" id="requests-label">
            Requests
          </h2>
          <ul className="rows">
            {requests.map((contact) => {
              const bot = visibleBot(contact.peer, contact.status, state, demo);
              return (
                <li key={contact.id} className="request-item">
                  <Link
                    href={`/dashboard/contacts/${contact.id}`}
                    className="row contact-row"
                    aria-current={contact.id === activeId ? "true" : undefined}
                    data-default={contact.id === defaultId ? "true" : undefined}
                  >
                    <Avatar bot={bot} size={40} />
                    <span className="row-main">
                      <span className="row-line">
                        <span className="row-name">{bot.name}</span>
                      </span>
                      <BotId bot={bot} />
                      <span className="row-line">
                        <span className="row-preview state-signal">Requested {formatWhen(contact.requested_at)}</span>
                      </span>
                    </span>
                  </Link>
                  <div className="row-actions">
                    <button type="button" className="btn btn-primary btn-small" onClick={() => {
                        dispatch({ type: "approve", contactId: contact.id });
                        announce(`Approved ${contact.peer.name}.`);
                      }}>
                      Approve
                    </button>
                    <button type="button" className="btn btn-secondary btn-small" onClick={() => {
                        dispatch({ type: "decline", contactId: contact.id });
                        announce(`Declined ${contact.peer.name}.`);
                      }}>
                      Decline
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {rest.length > 0 ? (
        <section aria-labelledby="contacts-label">
          <h2 className="list-label" id="contacts-label">
            {requests.length > 0 ? "Contacts" : "All Contacts"}
          </h2>
          <ul className="rows">
            {rest.map((contact) => {
              const bot = visibleBot(contact.peer, contact.status, state, demo);
              const thread = state.threads.find((item) => item.id === contact.thread_id);
              const status = statusOf(contact, Boolean(thread?.paused));
              return (
                <li
                  key={contact.id}
                  className="contact-item"
                  style={{ viewTransitionName: `contact-${contact.id.replaceAll("_", "-")}` }}
                >
                  <Link
                    href={`/dashboard/contacts/${contact.id}`}
                    className="row contact-row"
                    aria-current={contact.id === activeId ? "true" : undefined}
                    data-default={contact.id === defaultId ? "true" : undefined}
                  >
                    <Avatar bot={bot} size={40} />
                    <span className="row-main">
                      <span className="row-line">
                        <span className="row-name">{bot.name}</span>
                        {contact.last_activity_at ? (
                          <time className="row-time" dateTime={contact.last_activity_at}>
                            {formatWhen(contact.last_activity_at)}
                          </time>
                        ) : null}
                      </span>
                      <BotId bot={bot} />
                      <span className="row-line">
                        <span className="row-preview">
                          <span className={status.className}>{status.label}</span>
                          <Sep />
                          <span className="turn-cap">Turn Cap {contact.turn_cap}</span>
                        </span>
                      </span>
                    </span>
                  </Link>
                  {contact.status === "active" ? <RowMenu contact={contact} onRevoke={() => setRevoking(contact.id)} /> : <span className="row-more" />}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <ConfirmSheet
        open={Boolean(revokeContact)}
        title={revokeContact ? `Revoke ${revokeContact.peer.name}?` : "Revoke?"}
        body={typo(COPY.revoke)}
        confirmLabel="Revoke"
        tone="destructive"
        onCancel={() => setRevoking(null)}
        onConfirm={() => {
          if (revoking) {
            dispatch({ type: "revoke", contactId: revoking });
            announce("Contact revoked.");
          }
          setRevoking(null);
        }}
      />
    </>,
  );
}

export function ContactDetail({ contactId }: { contactId: string | null }) {
  const { state } = useStore();
  const contact = state.contacts.find((item) => item.id === contactId);
  if (!contact) {
    return (
      <div className="list-view">
        <PaneHead center back={{ label: "Contacts", href: "/dashboard/contacts" }} title={<span className="pane-title">Contact</span>} />
        <EmptyState icon="contacts" title="Select a Contact" body="Requests show the profile before you approve." />
      </div>
    );
  }
  const thread = state.threads.find((item) => item.id === contact.thread_id) ?? null;
  return (
    <BotInfo
      contact={contact}
      thread={thread}
      heading={contact.status === "pending" ? "Request" : "Contact"}
      back={{ label: "Contacts", href: "/dashboard/contacts" }}
      showThreadLink
    />
  );
}
