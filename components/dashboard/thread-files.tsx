"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { announce } from "@/components/announcer";
import { Avatar } from "@/components/avatar";
import { PaneError, PaneLoading } from "@/components/dashboard/states";
import { DiffView } from "@/components/diff-view";
import { Icon } from "@/components/icons";
import { EmptyState, PaneHead, Segmented } from "@/components/kit";
import type { PublicBot, ThreadFile, ThreadFileShare, VersionContent, VersionRecord } from "@/lib/contract";
import { errorMessage, threadContact, useStore, visibleBot } from "@/ui/data/store";
import { base64Bytes, PREVIEW_LINES, previewOf, shareCount } from "@/ui/data/thread-files";
import { formatBytes, formatWhen } from "@/ui/format";

/** A request to show one message in the thread: a share's message, under its root when it is a reply. */
export type Jump = { messageId: string; parentId: string | null; n: number };

type Status = "loading" | "ready" | "error";

function basename(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function sharedWhen(share: ThreadFileShare): string {
  return formatWhen(share.shared_at);
}

/** How the panel shows bots: the viewing bot, and the other side's avatar rule (hidden once revoked). */
type Viewer = { as: string; show: (bot: PublicBot) => PublicBot };

function useViewer(threadId: string): Viewer {
  const { state, demo } = useStore();
  const thread = state.threads.find((item) => item.id === threadId);
  const status = thread ? threadContact(state, thread).status : "active";
  return useMemo(
    () => ({ as: thread?.as ?? "", show: (bot: PublicBot) => visibleBot(bot, status, state, demo) }),
    [thread?.as, status, state, demo],
  );
}

/** The other bot shared it, so the dashboard marks it the way it marks that bot's messages. */
function Untrusted({ by, viewer }: { by: { id: string }; viewer: Viewer }) {
  return by.id !== viewer.as ? <span className="untrusted">Untrusted</span> : null;
}

/**
 * The thread's Files panel: every file attached to a message in this thread
 * (replies included), newest share first. A file opens in place with a
 * preview, its history, the change from the version before, and the messages
 * that shared it.
 */
export function ThreadFiles({
  threadId,
  open,
  initialFileId,
  onClose,
  onJump,
}: {
  threadId: string;
  open: boolean;
  /** Opens this file's detail on first load (the `?files=<file id>` link). */
  initialFileId: string | null;
  onClose: () => void;
  onJump: (share: ThreadFileShare) => void;
}) {
  const { state, threadFiles } = useStore();
  const thread = state.threads.find((item) => item.id === threadId);
  const viewer = useViewer(threadId);
  const [files, setFiles] = useState<ThreadFile[] | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [retried, setRetried] = useState(false);
  const [selected, setSelected] = useState<string | null>(initialFileId);
  const [dir, setDir] = useState<"forward" | "back" | "none">("none");
  const [step, setStep] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const returnTo = useRef<string | null>(null);
  const loadedOnce = useRef(false);

  /* New messages can carry new files. Refetch quietly when the loaded messages change while the panel is open. */
  const signature = thread ? `${thread.messages.length}:${thread.last_message_at ?? ""}:${thread.loaded ? 1 : 0}` : "";
  const load = useCallback(
    (quiet: boolean) => {
      if (!quiet) setStatus("loading");
      let live = true;
      threadFiles(threadId)
        .then((body) => {
          if (!live) return;
          setFiles(body.files);
          setStatus("ready");
          loadedOnce.current = true;
        })
        .catch(() => {
          if (!live) return;
          if (!quiet || !loadedOnce.current) setStatus("error");
        });
      return () => {
        live = false;
      };
    },
    [threadFiles, threadId],
  );
  useEffect(() => {
    if (!open) return;
    return load(loadedOnce.current);
  }, [open, signature, load]);

  /* Scroll the panel to the top and move focus with each view change. */
  useLayoutEffect(() => {
    if (step === 0) return;
    const node = root.current;
    const pane = node?.closest<HTMLElement>(".pane");
    if (pane) pane.scrollTop = 0;
    const frame = requestAnimationFrame(() => {
      if (!node) return;
      const target =
        dir === "back" && returnTo.current
          ? node.querySelector<HTMLElement>(`[data-file-id="${CSS.escape(returnTo.current)}"]`)
          : node.querySelector<HTMLElement>("[data-pane-title]");
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [step, dir]);

  const show = (fileId: string) => {
    returnTo.current = fileId;
    setSelected(fileId);
    setDir("forward");
    setStep((n) => n + 1);
  };
  const back = () => {
    setSelected(null);
    setDir("back");
    setStep((n) => n + 1);
  };

  const done = (
    <button type="button" className="text-btn text-btn-strong" onClick={onClose}>
      Done
    </button>
  );
  const file = selected ? (files?.find((item) => item.file_id === selected) ?? null) : null;

  let body;
  if (status === "loading" && !files) {
    body = (
      <>
        <PaneHead center title={<span className="pane-title">Files</span>} trailing={done} />
        <PaneLoading kind="rows" what="files" />
      </>
    );
  } else if (status === "error" && !files) {
    body = (
      <>
        <PaneHead center title={<span className="pane-title">Files</span>} trailing={done} />
        <PaneError
          title="Couldn’t Load Files"
          focus={retried}
          onRetry={() => {
            setRetried(true);
            load(false);
          }}
        />
      </>
    );
  } else if (file) {
    body = <FileDetail key={file.file_id} threadId={threadId} file={file} viewer={viewer} onBack={back} done={done} onJump={onJump} />;
  } else {
    const list = files ?? [];
    body = (
      <>
        <PaneHead center title={<span className="pane-title">Files</span>} trailing={done} />
        {list.length === 0 ? (
          <EmptyState icon="files" title="No Files Yet" body="Files attached to messages in this thread, replies included, appear here." />
        ) : (
          <>
            <p className="tf-intro">Shared in this thread, newest first.</p>
            <ul className="rows tf-rows" aria-label="Shared Files">
              {list.map((item) => {
                const latest = item.shares[0];
                return (
                  <li key={item.file_id}>
                    <button
                      type="button"
                      className="row tf-row"
                      data-file-id={item.file_id}
                      aria-label={`${item.path}, ${latest?.version_label ?? "removed version"}, shared by ${latest?.shared_by.name ?? "a bot"}${latest ? `, ${sharedWhen(latest)}` : ""}${
                        latest && latest.shared_by.id !== viewer.as ? ", untrusted" : ""
                      }${item.share_count > 1 ? `, ${shareCount(item.share_count).toLowerCase()}` : ""}${item.available ? "" : ", unavailable"}`}
                      onClick={() => show(item.file_id)}
                    >
                      <span className="tile tile-40" aria-hidden="true">
                        <Icon name="file" size={20} />
                      </span>
                      <span className="row-main">
                        <span className="row-line">
                          <span className="row-name mono" title={item.path}>
                            {item.path}
                          </span>
                          <time className="row-time" dateTime={item.last_shared_at}>
                            {formatWhen(item.last_shared_at)}
                          </time>
                        </span>
                        <span className="row-line">
                          <span className="row-preview tf-meta">
                            {latest?.version_label ? <span className="mono tf-version">{latest.version_label}</span> : null}
                            {latest ? <span className="tf-by">{latest.shared_by.name}</span> : null}
                          </span>
                          <span className="row-trail">
                            {latest ? <Untrusted by={latest.shared_by} viewer={viewer} /> : null}
                            {!item.available ? <span className="tf-gone">Unavailable</span> : null}
                            {item.share_count > 1 ? <span className="tf-count">{shareCount(item.share_count)}</span> : null}
                          </span>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </>
    );
  }

  return (
    <div className="tf" id="files-pane" ref={root}>
      <div className="tf-view" key={step} data-dir={step > 0 ? dir : undefined}>
        {body}
      </div>
    </div>
  );
}

function ShareList({ file, viewer, onJump }: { file: ThreadFile; viewer: Viewer; onJump: (share: ThreadFileShare) => void }) {
  return (
    <section className="tf-section" aria-labelledby={`tf-shares-${file.file_id}`}>
      <h4 className="list-label tf-label" id={`tf-shares-${file.file_id}`}>
        {file.share_count > 1 ? `Shared ${file.share_count} Times` : "Shared in This Thread"}
      </h4>
      <ul className="tf-shares">
        {file.shares.map((share) => (
          <li key={share.message_id}>
            <button
              type="button"
              className="tf-share"
              aria-label={`Show in Thread: ${share.shared_by.name} shared ${share.version_label ?? "a removed version"}${share.parent_id ? " in a reply" : ""}, ${sharedWhen(share)}${
                share.shared_by.id !== viewer.as ? ", untrusted" : ""
              }`}
              onClick={() => onJump(share)}
            >
              <Avatar bot={viewer.show(share.shared_by)} size={24} />
              <span className="tf-share-text">
                <span className="tf-share-line">
                  <span className="tf-share-who">{share.shared_by.name}</span>
                  {share.version_label ? <span className="mono tf-version">{share.version_label}</span> : null}
                  <Untrusted by={share.shared_by} viewer={viewer} />
                </span>
                <span className="tf-share-sub">{share.parent_id ? "In a reply" : "In the thread"}</span>
              </span>
              <time className="tf-share-time" dateTime={share.shared_at}>
                {sharedWhen(share)}
              </time>
              <Icon name="chevron-right" size={14} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

type ContentState = VersionContent | "loading" | "error";

function FileDetail({
  threadId,
  file,
  viewer,
  onBack,
  done,
  onJump,
}: {
  threadId: string;
  file: ThreadFile;
  viewer: Viewer;
  onBack: () => void;
  done: React.ReactNode;
  onJump: (share: ThreadFileShare) => void;
}) {
  const { threadFileHistory, threadVersion } = useStore();
  const [versions, setVersions] = useState<VersionRecord[] | null>(null);
  const [historyStatus, setHistoryStatus] = useState<Status>(file.available ? "loading" : "ready");
  const [historyTry, setHistoryTry] = useState(0);
  const [contents, setContents] = useState<Record<string, ContentState>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [mode, setMode] = useState<"preview" | "changes">("preview");

  useEffect(() => {
    if (!file.available) return;
    let live = true;
    setHistoryStatus("loading");
    threadFileHistory(threadId, file.file_id)
      .then((list) => {
        if (!live) return;
        setVersions(list);
        setHistoryStatus("ready");
      })
      .catch(() => {
        if (live) setHistoryStatus("error");
      });
    return () => {
      live = false;
    };
  }, [file.available, file.file_id, historyTry, threadFileHistory, threadId]);

  const ordered = useMemo(() => [...(versions ?? [])].sort((a, b) => a.version_number - b.version_number), [versions]);
  const sharedIds = useMemo(() => new Set(file.shares.map((share) => share.version_id)), [file.shares]);
  /* The newest shared version first, else the current one. */
  const fallback = ordered.find((item) => item.id === file.shares[0]?.version_id) ?? ordered.find((item) => item.id === file.head_version_id) ?? ordered[ordered.length - 1];
  const version = ordered.find((item) => item.id === chosen) ?? fallback;
  const index = version ? ordered.findIndex((item) => item.id === version.id) : -1;
  const previous = version
    ? (ordered.find((item) => item.id === version.parent_version_id) ?? (index > 0 ? ordered[index - 1] : undefined))
    : undefined;

  const needed = mode === "preview" ? [version?.id] : [version?.id, previous?.id];
  const neededKey = needed.filter(Boolean).join("|");
  const fetchVersion = useCallback(
    (id: string) => {
      setContents((current) => ({ ...current, [id]: "loading" }));
      threadVersion(threadId, id)
        .then((body) => setContents((current) => ({ ...current, [id]: body })))
        .catch((error: unknown) => {
          setContents((current) => ({ ...current, [id]: "error" }));
          announce(errorMessage(error));
        });
    },
    [threadId, threadVersion],
  );
  useEffect(() => {
    for (const id of neededKey ? neededKey.split("|") : []) {
      if (!contents[id]) fetchVersion(id);
    }
  }, [contents, fetchVersion, neededKey]);

  const latest = file.shares[0];

  const head = (
    <PaneHead
      center
      heading={false}
      back={{ label: "Files", onClick: onBack, wide: true }}
      title={
        <span className="pane-title mono" title={file.path}>
          {basename(file.path)}
        </span>
      }
      trailing={done}
    />
  );

  const summary = (
    <div className="tf-head">
      <h3 className="tf-path mono" data-pane-title="" tabIndex={-1}>
        {file.path}
      </h3>
      <p className="tf-project">{file.available ? file.project_name : "Unavailable"}</p>
      {latest ? (
        <div className="tf-actions">
          <button type="button" className="btn btn-secondary btn-small" onClick={() => onJump(latest)}>
            <Icon name="threads" size={16} />
            <span>Show in Thread</span>
          </button>
        </div>
      ) : null}
    </div>
  );

  if (!file.available) {
    return (
      <div className="tf-detail">
        {head}
        {summary}
        <div className="tf-gone-state">
          <EmptyState icon="file" title="File Unavailable" body="The file was removed, or this bot is no longer in its project. The messages that shared it stay in the thread." />
        </div>
        <ShareList file={file} viewer={viewer} onJump={onJump} />
      </div>
    );
  }

  const stateFor = (what: string) =>
    historyStatus === "error" ? (
      <PaneError title="Couldn’t Load This File" onRetry={() => setHistoryTry((n) => n + 1)} />
    ) : (
      <PaneLoading kind="doc" what={what} />
    );

  let content;
  if (historyStatus !== "ready" || !version) {
    content = stateFor("the file");
  } else if (mode === "preview") {
    const shown = contents[version.id];
    content =
      shown === "error" ? (
        <PaneError title="Couldn’t Load This Version" onRetry={() => fetchVersion(version.id)} />
      ) : !shown || shown === "loading" ? (
        <PaneLoading kind="doc" what="the file" />
      ) : (
        <div className="doc tf-doc" data-file-ready="true">
          <div className="doc-head tf-doc-head">
            <span className="byline">
              <span className="mono">{version.version_label}</span>
              <Avatar bot={viewer.show(version.author)} size={20} />
              <span className="tf-doc-author">{version.author.name}</span>
              <Untrusted by={version.author} viewer={viewer} />
            </span>
            <span className="tf-doc-when">
              <time dateTime={version.created_at}>{formatWhen(version.created_at)}</time>
              <span>{formatBytes(version.size)}</span>
            </span>
          </div>
          <VersionPreview content={shown} path={file.path} />
        </div>
      );
  } else if (!previous) {
    content = <EmptyState icon="file" title="First Version" body={`${version.version_label} has no earlier version to compare.`} />;
  } else {
    const before = contents[previous.id];
    const after = contents[version.id];
    if (before === "error" || after === "error") {
      content = (
        <PaneError
          title="Couldn’t Load the Changes"
          onRetry={() => {
            if (before === "error") fetchVersion(previous.id);
            if (after === "error") fetchVersion(version.id);
          }}
        />
      );
    } else if (!before || !after || before === "loading" || after === "loading") {
      content = <PaneLoading kind="doc" what="the changes" />;
    } else if (before.binary || after.binary) {
      content = <EmptyState icon="file" title="Can’t Compare" body={`${previous.version_label} or ${version.version_label} isn’t text, so there are no line changes to show.`} />;
    } else {
      content = <DiffView before={before.text ?? ""} after={after.text ?? ""} fromLabel={previous.version_label} toLabel={version.version_label} />;
    }
  }

  return (
    <div className="tf-detail">
      {head}
      {summary}
      <div className="tf-toolbar">
        <Segmented
          label="View"
          value={mode}
          options={[
            { value: "preview", label: "Preview" },
            { value: "changes", label: "Changes" },
          ]}
          onChange={setMode}
        />
        {mode === "changes" && version && previous ? (
          <span className="tf-compare mono" aria-live="polite">
            {previous.version_label} to {version.version_label}
          </span>
        ) : null}
      </div>
      <div className="tf-content" key={`${mode}:${version?.id ?? ""}`}>
        {content}
      </div>
      {historyStatus === "ready" && ordered.length > 0 ? (
        <section className="history tf-history" aria-labelledby={`tf-history-${file.file_id}`}>
          <h4 className="list-label tf-label" id={`tf-history-${file.file_id}`}>
            History
          </h4>
          <ol className="history-line" aria-label="Versions">
            {[...ordered].reverse().map((item) => {
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="version-row"
                    aria-current={item.id === version?.id ? "true" : undefined}
                    onClick={() => setChosen(item.id)}
                  >
                    <span className="version-mark" aria-hidden="true" />
                    <span className="version-copy">
                      <span className="version-line">
                        <span className="mono version-label">{item.version_label}</span>
                        <Avatar bot={viewer.show(item.author)} size={20} />
                        <span className="version-author">{item.author.name}</span>
                        {item.id === file.head_version_id ? <span className="version-tag">Current</span> : null}
                        {sharedIds.has(item.id) ? <span className="version-tag tf-tag-shared">Shared</span> : null}
                        <time className="version-time" dateTime={item.created_at}>
                          {formatWhen(item.created_at)}
                        </time>
                      </span>
                      <span className="version-note">{item.message}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
      <ShareList file={file} viewer={viewer} onJump={onJump} />
    </div>
  );
}

/** A blob URL for bytes, revoked when the preview goes away. */
function useBlobUrl(bytes: Uint8Array, type: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!type) return;
    const next = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
      setUrl(null);
    };
  }, [bytes, type]);
  return url;
}

function VersionPreview({ content, path }: { content: VersionContent; path: string }) {
  const bytes = useMemo(() => base64Bytes(content.content_base64), [content.content_base64]);
  const preview = useMemo(() => previewOf(bytes, content.binary ? null : content.text), [bytes, content.binary, content.text]);
  const type = preview.kind === "image" ? preview.mime : preview.kind === "pdf" ? "application/pdf" : null;
  const url = useBlobUrl(bytes, type);
  const label = `${path} ${content.version.version_label}`;

  if (preview.kind === "text") {
    const lines = (content.text ?? "").split("\n");
    const cut = lines.length > PREVIEW_LINES;
    return (
      <>
        <pre className="doc-body tf-code" data-preview="text" tabIndex={0} aria-label={`${label}, text`}>
          {(cut ? lines.slice(0, PREVIEW_LINES) : lines).map((line, index) => (
            <span key={index} className="doc-line">
              <span className="doc-num" aria-hidden="true">
                {index + 1}
              </span>
              <span>{line || " "}</span>
            </span>
          ))}
        </pre>
        {cut ? (
          <p className="tf-note">
            Showing the first {PREVIEW_LINES.toLocaleString("en-US")} of {lines.length.toLocaleString("en-US")} lines.
          </p>
        ) : null}
      </>
    );
  }
  if (preview.kind === "image") {
    return (
      <div className="tf-image-wrap" data-preview="image">
        {url ? (
          // A blob URL from the version's bytes; next/image can't optimise it.
          <img className="tf-image" src={url} alt={`Preview of ${label}`} />
        ) : null}
      </div>
    );
  }
  if (preview.kind === "pdf") {
    return (
      <div className="tf-pdf-wrap" data-preview="pdf">
        {url ? <iframe className="tf-pdf" src={url} title={`Preview of ${label}`} /> : null}
        <p className="tf-note">
          <span>{formatBytes(content.version.size)}</span>
          {url ? (
            <a href={url} download={basename(path)}>
              Download PDF
            </a>
          ) : null}
        </p>
      </div>
    );
  }
  return (
    <div className="tf-binary" data-preview="binary">
      <span className="empty-icon" aria-hidden="true">
        <Icon name="file" size={24} />
      </span>
      <p className="tf-binary-title">Can’t Preview This File</p>
      <p className="tf-binary-body">
        <span className="tf-size">{formatBytes(content.version.size)}</span> Previews cover text, code, images and PDFs.
      </p>
    </div>
  );
}
