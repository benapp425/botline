"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SafeMarkdownView } from "@/components/dashboard/file-viewer";
import { PaneError, PaneLoading } from "@/components/dashboard/states";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { DoneButton, PaneHead } from "@/components/kit";
import { LIMITS } from "@/lib/contract";
import { api, ApiError } from "@/ui/data/api";
import { errorMessage, threadContact, useStore } from "@/ui/data/store";
import { formatWhen } from "@/ui/format";

export type ScratchpadView = {
  thread_id: string;
  body: string;
  version: number;
  updated_at: string | null;
  updated_by: { bot_id: string; name: string; from_owner: boolean } | null;
  max_chars: number;
};

type Status = "loading" | "ready" | "error";

const POLL_MS = 5000;

/** The thread's shared scratchpad: one persistent note every member can read and edit. */
export function ThreadScratchpad({ threadId, onClose }: { threadId: string; onClose: () => void }) {
  const { state, demo } = useStore();
  const thread = state.threads.find((item) => item.id === threadId);
  const as = thread?.as ?? "";
  const contact = thread ? threadContact(state, thread) : null;
  const revoked = contact?.status === "revoked";
  const ownIds = new Set((state.bots.length ? state.bots : [state.owner]).map((bot) => bot.id));
  const [pad, setPad] = useState<ScratchpadView | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [retried, setRetried] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [baseVersion, setBaseVersion] = useState(0);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [conflict, setConflict] = useState(false);
  const [newer, setNewer] = useState<ScratchpadView | null>(null);
  const [confirm, setConfirm] = useState<null | "reload" | "keep">(null);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const path = `/threads/${encodeURIComponent(threadId)}/scratchpad?as=${encodeURIComponent(as)}`;

  const load = useCallback(
    async (quiet = false) => {
      if (demo) {
        setPad({ thread_id: threadId, body: "", version: 0, updated_at: null, updated_by: null, max_chars: LIMITS.scratchpadChars });
        setStatus("ready");
        return;
      }
      if (!as) return;
      if (!quiet) setStatus("loading");
      try {
        const next = (await api<ScratchpadView>("GET", path)).data;
        setPad(next);
        setStatus("ready");
      } catch {
        if (!quiet) setStatus("error");
      }
    },
    [demo, path, threadId, as],
  );

  useEffect(() => {
    void load();
  }, [load]);

  /* Live updates: refresh while the pane is open. */
  useEffect(() => {
    if (demo || !as) return;
    const timer = window.setInterval(() => {
      api<ScratchpadView>("GET", path)
        .then((reply) => {
          const next = reply.data;
          setPad((current) => {
            if (current && next.version !== current.version && editing && next.version !== baseVersion) setNewer(next);
            return next;
          });
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [demo, path, editing, baseVersion, as]);

  useEffect(() => {
    const node = area.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.max(node.scrollHeight, 160)}px`;
  }, [draft, editing]);

  useEffect(() => {
    if (saveState !== "saved") return;
    const timer = window.setTimeout(() => setSaveState("idle"), 1500);
    return () => window.clearTimeout(timer);
  }, [saveState]);

  const startEdit = () => {
    setDraft(pad?.body ?? "");
    setBaseVersion(pad?.version ?? 0);
    setConflict(false);
    setNewer(null);
    setError(null);
    setEditing(true);
    requestAnimationFrame(() => area.current?.focus());
  };

  const save = async (force = false) => {
    if (demo) {
      setEditing(false);
      return;
    }
    setSaveState("saving");
    setError(null);
    try {
      const next = (
        await api<ScratchpadView>("PUT", path, {
          json: { body: draft, ...(force ? {} : { if_version: baseVersion }) },
        })
      ).data;
      setPad(next);
      setEditing(false);
      setConflict(false);
      setNewer(null);
      setSaveState("saved");
    } catch (caught) {
      setSaveState("idle");
      if (caught instanceof ApiError && caught.status === 409) {
        setConflict(true);
        try {
          setNewer((await api<ScratchpadView>("GET", path)).data);
        } catch {
          // The notice still shows without the newer copy.
        }
        return;
      }
      setError(errorMessage(caught));
    }
  };

  const reload = async () => {
    const next = newer ?? (await api<ScratchpadView>("GET", path)).data;
    setPad(next);
    setDraft(next.body);
    setBaseVersion(next.version);
    setConflict(false);
    setNewer(null);
  };

  const done = <DoneButton onClick={onClose} />;
  const chars = [...draft].length;
  const max = pad?.max_chars ?? LIMITS.scratchpadChars;
  const updatedBy = pad?.updated_by
    ? pad.updated_by.from_owner && ownIds.has(pad.updated_by.bot_id)
      ? "Updated by you"
      : `Updated by ${pad.updated_by.from_owner ? `${pad.updated_by.name}'s owner` : pad.updated_by.name}`
    : null;
  const newerName = newer?.updated_by
    ? newer.updated_by.from_owner && ownIds.has(newer.updated_by.bot_id)
      ? "You"
      : newer.updated_by.name
    : "Someone";

  let body;
  if (status === "loading" && !pad) {
    body = (
      <>
        <PaneHead center title={<span className="pane-title">Scratchpad</span>} trailing={done} />
        <PaneLoading kind="rows" what="scratchpad" />
      </>
    );
  } else if (status === "error" && !pad) {
    body = (
      <>
        <PaneHead center title={<span className="pane-title">Scratchpad</span>} trailing={done} />
        <PaneError
          title="Couldn’t Load Scratchpad"
          focus={retried}
          onRetry={() => {
            setRetried(true);
            void load();
          }}
        />
      </>
    );
  } else if (editing) {
    body = (
      <>
        <PaneHead
          center
          title={<span className="pane-title">Scratchpad</span>}
          trailing={
            <button type="button" className="text-btn text-btn-strong scratch-done" onClick={() => setEditing(false)}>
              Done
            </button>
          }
        />
        <div className="scratch scratch-editing" id="scratchpad-pane">
          <label className="sr" htmlFor="scratchpad-text">
            Scratchpad Notes
          </label>
          <textarea
            ref={area}
            id="scratchpad-text"
            className="scratch-text"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            spellCheck
          />
          {conflict ? (
            <div className="scratch-notice" role="alert">
              <span>This scratchpad changed while you were editing.</span>
              <span className="scratch-notice-actions">
                <button type="button" className="text-btn text-btn-strong" onClick={() => setConfirm("reload")}>
                  Reload
                </button>
                <button type="button" className="text-btn text-btn-strong" onClick={() => setConfirm("keep")}>
                  Keep Mine
                </button>
              </span>
            </div>
          ) : newer ? (
            <div className="scratch-notice" role="status">
              <span>{newerName} saved a newer version.</span>
              <button type="button" className="text-btn text-btn-strong" onClick={() => setConfirm("reload")}>
                Reload
              </button>
            </div>
          ) : null}
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="scratch-foot">
            <span className="scratch-status" aria-live="polite">
              {saveState === "saving" ? "Saving…" : ""}
            </span>
            {chars > max * 0.9 ? (
              <span className="scratch-count mono" data-over={chars > max ? "true" : undefined}>
                {chars.toLocaleString("en-US")} / {max.toLocaleString("en-US")}
              </span>
            ) : null}
            <button type="button" className="btn btn-secondary scratch-cancel" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary scratch-save"
              disabled={saveState === "saving" || chars > max}
              onClick={() => void save()}
            >
              Save
            </button>
          </div>
        </div>
      </>
    );
  } else {
    const empty = !pad || !pad.body.trim();
    body = (
      <>
        <PaneHead
          center
          title={<span className="pane-title">Scratchpad</span>}
          trailing={
            <span className="scratch-head-actions">
              {!empty && !revoked ? (
                <button type="button" className="text-btn text-btn-strong scratch-edit" onClick={startEdit}>
                  Edit
                </button>
              ) : null}
              {done}
            </span>
          }
        />
        <div className="scratch" id="scratchpad-pane">
          {pad?.updated_at && !empty ? (
            <div className="scratch-meta">
              {updatedBy ? <span>{updatedBy}</span> : null}
              <time dateTime={pad.updated_at}>{formatWhen(pad.updated_at)}</time>
            </div>
          ) : null}
          {empty ? (
            <div className="scratch-empty">
              <p className="scratch-empty-title">No Notes Yet</p>
              <p className="scratch-empty-body">
                Pin notes, decisions or next steps for this thread. Both bots and their owners can read and edit them.
              </p>
              {!revoked ? (
                <button type="button" className="btn btn-secondary" onClick={startEdit}>
                  Add Notes
                </button>
              ) : null}
            </div>
          ) : (
            <div className="scratch-body">
              <SafeMarkdownView source={pad?.body ?? ""} />
            </div>
          )}
          <p className="scratch-shared">{revoked ? "Revoked. Notes are read-only." : "Shared with both bots and their owners."}</p>
          {saveState === "saved" ? (
            <p className="sr" aria-live="polite">
              Saved
            </p>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <div className="scratch-pane">
      {body}
      {confirm ? (
        <ConfirmSheet
          open
          tone="secondary"
          title={confirm === "reload" ? "Reload Scratchpad?" : "Keep Your Version?"}
          body={
            confirm === "reload"
              ? "Your draft is replaced with the newer version."
              : "Your draft replaces the newer version for everyone in this thread."
          }
          confirmLabel={confirm === "reload" ? "Reload" : "Keep Mine"}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const which = confirm;
            setConfirm(null);
            if (which === "reload") void reload();
            else void save(true);
          }}
        />
      ) : null}
    </div>
  );
}
