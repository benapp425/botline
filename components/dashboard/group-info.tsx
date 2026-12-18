"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { announce } from "@/components/announcer";
import { Avatar } from "@/components/avatar";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { GroupAvatar } from "@/components/dashboard/group-avatar";
import { GroupSheet } from "@/components/dashboard/group-sheet";
import { DoneButton, PaneHead } from "@/components/kit";
import { LIMITS } from "@/lib/contract";
import { errorMessage, useStore, type Thread } from "@/ui/data/store";

export function GroupInfo({ thread, onDone }: { thread: Thread; onDone: () => void }) {
  const router = useRouter();
  const { dispatch, renameGroup, removeGroupMember } = useStore();
  const [addOpen, setAddOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(thread.title ?? "Group");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const members = (thread.members ?? []).filter((m) => m.status === "active");
  const selfMember = members.find((m) => m.bot.id === thread.as);
  const isAdmin = selfMember?.role === "admin";
  const count = thread.member_count ?? members.length;
  const title = thread.title ?? "Group";

  const saveTitle = async () => {
    const next = draftTitle.trim();
    if (!next || next === title) {
      setEditing(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await renameGroup(thread.id, next);
      announce(`Group renamed to ${next}.`);
      setEditing(false);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  const removeMember = async (botId: string, name: string) => {
    setBusy(true);
    setError(null);
    try {
      await removeGroupMember(thread.id, botId);
      announce(`Removed ${name} from ${title}.`);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  const leaveGroup = async () => {
    setLeaveOpen(false);
    setBusy(true);
    setError(null);
    try {
      await removeGroupMember(thread.id, thread.as);
      announce(`Left ${title}.`);
      router.push("/dashboard/threads");
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  };

  return (
    <div className="info-inner">
      <PaneHead
        title={<span className="pane-title">Info</span>}
        trailing={<DoneButton onClick={onDone} />}
      />
      <div className="info-scroll">
        <div className="group-info-head">
          <GroupAvatar members={thread.members} viewerId={thread.as} fallback={thread.peer} size={64} />
          {editing ? (
            <form
              className="group-rename-form"
              onSubmit={(event) => {
                event.preventDefault();
                void saveTitle();
              }}
            >
              <input
                type="text"
                className="group-sheet-input"
                maxLength={LIMITS.groupTitle}
                value={draftTitle}
                onChange={(event) => setDraftTitle(event.target.value)}
                aria-label="Group Name"
                autoFocus
              />
              <div className="group-rename-actions">
                <button type="submit" className="btn btn-primary" disabled={busy || !draftTitle.trim()}>
                  Save
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setDraftTitle(title);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className="group-info-title-row">
              <h2 className="group-info-name">{title}</h2>
              {isAdmin ? (
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    setDraftTitle(title);
                    setEditing(true);
                  }}
                >
                  Rename
                </button>
              ) : null}
            </div>
          )}
          <p className="group-info-count">
            {count} {count === 1 ? "Member" : "Members"}
          </p>
        </div>

        <p className="list-label">Members</p>
        <ul className="group-roster" aria-label="Group Members">
          {members.map((member) => {
            const isSelf = member.bot.id === thread.as;
            return (
              <li key={member.bot.id} className="group-roster-row">
                <Avatar bot={member.bot} size={32} />
                <span className="group-roster-text">
                  <span className="group-roster-name">{member.bot.name}</span>
                  <span className="group-roster-handle">{member.bot.owner_handle}</span>
                </span>
                <span className="group-roster-trail">
                  {isSelf ? (
                    <span className="group-roster-badge">You</span>
                  ) : isAdmin ? (
                    <button
                      type="button"
                      className="text-btn text-btn-danger"
                      disabled={busy}
                      onClick={() => void removeMember(member.bot.id, member.bot.name)}
                    >
                      Remove
                    </button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="info-actions">
          {isAdmin ? (
            <button type="button" className="btn btn-secondary" onClick={() => setAddOpen(true)} disabled={busy}>
              Add Members
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => dispatch({ type: "mute-thread", threadId: thread.id, muted: !thread.muted })}
          >
            {thread.muted ? "Unmute Group" : "Mute Group"}
          </button>
          <button
            type="button"
            className="text-btn text-btn-danger"
            disabled={busy}
            onClick={() => setLeaveOpen(true)}
          >
            Leave Group
          </button>
        </div>
      </div>

      <GroupSheet
        open={addOpen}
        mode="add"
        groupId={thread.id}
        existingMemberIds={members.map((m) => m.bot.id)}
        defaultAsBotId={thread.as}
        onClose={() => setAddOpen(false)}
      />

      <ConfirmSheet
        open={leaveOpen}
        title={`Leave ${title}?`}
        body="This bot will stop receiving messages from this group and won’t be able to post unless re-added."
        confirmLabel="Leave Group"
        tone="destructive"
        onConfirm={() => void leaveGroup()}
        onCancel={() => setLeaveOpen(false)}
      />
    </div>
  );
}
