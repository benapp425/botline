"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { announce } from "@/components/announcer";
import { Avatar } from "@/components/avatar";
import { PaneError, PaneLoading } from "@/components/dashboard/states";
import { DiffView } from "@/components/diff-view";
import { Icon } from "@/components/icons";
import { SafeMarkdownView, type ViewerEntry } from "@/components/dashboard/file-viewer";
import { DoneButton, EmptyState, PaneHead, Segmented } from "@/components/kit";
import { isMarkdownPath } from "@/lib/safe-markdown";
import type { PublicBot, ThreadFile, ThreadFileShare, VersionContent, VersionRecord } from "@/lib/contract";
import { errorMessage, threadContact, useStore, visibleBot } from "@/ui/data/store";
import { signatureOf } from "@/lib/file-kind";
import { base64Bytes, PREVIEW_LINES, previewOf, rowDetail, shareCount } from "@/ui/data/thread-files";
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
 * Version bytes read once per panel: the list's thumbnails and the detail's
 * preview share them, so opening an image doesn't fetch it again. A failed
 * read is forgotten so Try Again reads it afresh. Thumbnail URLs are revoked
 * when the panel goes away.
 */
type VersionCache = {
  read: (versionId: string) => Promise<VersionContent>;
  /** A blob URL for an image version's bytes, or null when they aren't an image. */
  thumb: (versionId: string) => Promise<string | null>;
  /** The thumbnail URL if it is already made, so a row shows it on its first frame. */
  thumbNow: (versionId: string) => string | null | undefined;
};

function useVersionCache(threadId: string): VersionCache {
  const { threadVersion } = useStore();
  const [cache] = useState(() => ({
    reads: new Map<string, Promise<VersionContent>>(),
    thumbs: new Map<string, Promise<string | null>>(),
    made: new Map<string, string | null>(),
    gone: false,
  }));
  useEffect(() => {
    cache.gone = false;
    return () => {
      cache.gone = true;
      for (const url of cache.made.values()) if (url) URL.revokeObjectURL(url);
      cache.made.clear();
      cache.thumbs.clear();
    };
  }, [cache]);
  return useMemo(() => {
    const read = (versionId: string) => {
      const known = cache.reads.get(versionId);
      if (known) return known;
      const next = threadVersion(threadId, versionId);
      cache.reads.set(versionId, next);
      next.catch(() => cache.reads.delete(versionId));
      return next;
    };
    const thumb = (versionId: string) => {
      const known = cache.thumbs.get(versionId);
      if (known) return known;
      const next = read(versionId).then((content) => {
        const bytes = base64Bytes(content.content_base64);
        const signature = signatureOf(bytes);
        const url = signature?.kind === "image" && !cache.gone ? URL.createObjectURL(new Blob([bytes as BlobPart], { type: signature.mime })) : null;
        if (!cache.gone) cache.made.set(versionId, url);
        return url;
      });
      cache.thumbs.set(versionId, next);
      next.catch(() => cache.thumbs.delete(versionId));
      return next;
    };
    return { read, thumb, thumbNow: (versionId: string) => cache.made.get(versionId) };
  }, [cache, threadId, threadVersion]);
}

/**
 * A row's 36 px tile, by what the newest shared version is: a thumbnail for
 * an image, a page with a PDF tag, lines for text and code, else a page. An
 * unavailable file, or one whose kind is unknown, gets the page.
 */
function FileTile({ file, versions }: { file: ThreadFile; versions: VersionCache }) {
  const versionId = file.shares[0]?.version_id ?? file.head_version_id;
  const kind = file.available ? file.kind : null;
  if (kind === "image" && versionId) return <Thumbnail versionId={versionId} versions={versions} />;
  if (kind === "pdf") {
    return (
      <span className="tile tf-tile" data-kind="pdf" aria-hidden="true">
        <Icon name="file" size={20} />
        <span className="tf-tile-tag">PDF</span>
      </span>
    );
  }
  return (
    <span className="tile tf-tile" data-kind={kind === "text" ? "text" : "file"} aria-hidden="true">
      <Icon name={kind === "text" ? "lines" : "file"} size={20} />
    </span>
  );
}

/** Loads the image when its row comes near the screen; a page glyph if it can't be shown. */
function Thumbnail({ versionId, versions }: { versionId: string; versions: VersionCache }) {
  const [url, setUrl] = useState<string | null | undefined>(() => versions.thumbNow(versionId));
  const [failed, setFailed] = useState(false);
  const node = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (url !== undefined) return;
    const target = node.current;
    if (!target) return;
    let live = true;
    const start = () => {
      versions
        .thumb(versionId)
        .then((next) => {
          if (live) setUrl(next);
        })
        .catch(() => {
          if (live) setFailed(true);
        });
    };
    if (typeof IntersectionObserver === "undefined") {
      start();
      return () => {
        live = false;
      };
    }
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        watch.disconnect();
        start();
      },
      { root: target.closest(".pane"), rootMargin: "200px 0px" },
    );
    watch.observe(target);
    return () => {
      live = false;
      watch.disconnect();
    };
  }, [url, versionId, versions]);
  if (failed || url === null) {
    return (
      <span className="tile tf-tile" data-kind="file" aria-hidden="true">
        <Icon name="file" size={20} />
      </span>
    );
  }
  return (
    <span className="tile tf-tile tf-thumb" data-kind="image" data-thumb={url ? "ready" : "loading"} aria-hidden="true" ref={node}>
      {url ? (
        // A blob URL from the version's bytes; next/image can't optimise it.
        <img src={url} alt="" decoding="async" onError={() => setFailed(true)} />
      ) : null}
    </span>
  );
}

/**
 * The thread's Files panel: every file attached to a message in this thread
 * (replies included), newest share first. A file opens in place with a
 * preview, its history, the change from the version before, and the messages
 * that shared it.
 */
export type FileTarget = { fileId: string; versionId?: string | null; n: number };

export function ThreadFiles({
  threadId,
  open,
  initialFileId,
  target,
  onClose,
  onJump,
  onOpenViewer,
}: {
  threadId: string;
  open: boolean;
  /** Opens this file's detail on first load (the `?files=<file id>` link). */
  initialFileId: string | null;
  /** Programmatic focus on one file/version (e.g. from the full-window viewer's Details button). */
  target?: FileTarget | null;
  onClose: () => void;
  onJump: (share: ThreadFileShare) => void;
  onOpenViewer?: (items: ViewerEntry[], index: number) => void;
}) {
  const { state, threadFiles } = useStore();
  const thread = state.threads.find((item) => item.id === threadId);
  const viewer = useViewer(threadId);
  const versions = useVersionCache(threadId);
  const [files, setFiles] = useState<ThreadFile[] | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [retried, setRetried] = useState(false);
  const [selected, setSelected] = useState<string | null>(initialFileId);
  const [preferredVersionId, setPreferredVersionId] = useState<string | null>(null);
  const lastTargetN = useRef<number>(0);
  useEffect(() => {
    if (!target || target.n === lastTargetN.current) return;
    lastTargetN.current = target.n;
    returnTo.current = target.fileId;
    setSelected(target.fileId);
    setPreferredVersionId(target.versionId ?? null);
    setDir("forward");
    setStep((n) => n + 1);
  }, [target]);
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

  const done = <DoneButton onClick={onClose} />;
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
    const viewerEntries: ViewerEntry[] = (files ?? [])
      .filter((item) => item.available && (item.shares[0]?.version_id ?? item.head_version_id))
      .map((item) => {
        const latestShare = item.shares[0];
        const verId = item.file_id === file.file_id && preferredVersionId
          ? preferredVersionId
          : (latestShare?.version_id ?? item.head_version_id ?? "");
        const verLabel = latestShare?.version_label ?? item.head_version_label;
        const author = latestShare?.version_author ?? item.uploaded_by ?? null;
        return {
          fileId: item.file_id,
          versionId: verId,
          path: item.path,
          versionLabel: verLabel,
          size: item.size,
          untrusted: author !== null && author.id !== viewer.as,
        };
      });
    body = (
      <FileDetail
        key={file.file_id}
        threadId={threadId}
        file={file}
        initialVersionId={preferredVersionId}
        viewer={viewer}
        versions={versions}
        onBack={back}
        done={done}
        onJump={onJump}
        onOpenViewer={
          onOpenViewer
            ? (activeVersionId, activeVersionLabel, activeSize, activeUntrusted) => {
                const entries = viewerEntries.map((entry) =>
                  entry.fileId === file.file_id
                    ? { ...entry, versionId: activeVersionId, versionLabel: activeVersionLabel, size: activeSize, untrusted: activeUntrusted }
                    : entry,
                );
                const idx = Math.max(0, entries.findIndex((entry) => entry.fileId === file.file_id));
                onOpenViewer(entries, idx);
              }
            : undefined
        }
      />
    );
  } else {
    const list = files ?? [];
    const hasWorkspace = list.some((item) => item.source === "workspace" || item.in_workspace);
    body = (
      <>
        <PaneHead center title={<span className="pane-title">Files</span>} trailing={done} />
        {list.length === 0 ? (
          <EmptyState
            icon="files"
            title="No Files Yet"
            body="Files attached to messages in this thread, replies included, and files added to its workspace appear here."
          />
        ) : (
          <>
            <p className="tf-intro">{hasWorkspace ? "Files in this thread, newest first." : "Shared in this thread, newest first."}</p>
            <ul className="rows tf-rows" aria-label="Shared Files">
              {list.map((item) => {
                /* Line 2 names who wrote the newest shared version, not who shared it last; an unavailable file says so there instead. */
                const { version: shown, author, unavailable, spoken } = rowDetail(item);
                const untrusted = author !== null && author.id !== viewer.as;
                const isWorkspaceOnly = item.source === "workspace" || item.share_count === 0;
                const count = isWorkspaceOnly ? "Workspace" : item.share_count > 1 ? shareCount(item.share_count) : null;
                /* Untrusted always holds line 2; the share count/workspace tag then moves up beside the time. */
                const countUp = untrusted && count !== null;
                const label = [
                  item.path,
                  formatWhen(item.last_shared_at),
                  countUp ? count.toLowerCase() : null,
                  spoken,
                  untrusted ? "untrusted" : null,
                  count && !countUp ? count.toLowerCase() : null,
                ]
                  .filter(Boolean)
                  .join(", ");
                return (
                  <li key={item.file_id}>
                    <button type="button" className="row tf-row" data-file-id={item.file_id} aria-label={label} onClick={() => show(item.file_id)}>
                      <FileTile file={item} versions={versions} />
                      <span className="row-main">
                        <span className="row-line">
                          <span className="row-name mono" title={item.path}>
                            {item.path}
                          </span>
                          <span className="row-trail tf-when">
                            <time className="row-time" dateTime={item.last_shared_at}>
                              {formatWhen(item.last_shared_at)}
                            </time>
                            {countUp ? <span className="tf-count">{count}</span> : null}
                          </span>
                        </span>
                        <span className="row-line">
                          <span className="row-preview tf-meta">
                            {shown ? <span className="mono tf-version">{shown}</span> : null}
                            {author ? <span className="tf-by">{author.name}</span> : null}
                            {unavailable ? <span className="tf-gone">Unavailable</span> : null}
                          </span>
                          <span className="row-trail">
                            {untrusted ? <span className="untrusted">Untrusted</span> : null}
                            {count && !countUp ? <span className="tf-count">{count}</span> : null}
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
  if (file.shares.length === 0) {
    const uploader = file.uploaded_by;
    const when = file.uploaded_at ?? file.last_shared_at;
    return (
      <section className="tf-section" aria-labelledby={`tf-shares-${file.file_id}`}>
        <h4 className="list-label tf-label" id={`tf-shares-${file.file_id}`}>
          Added to the Workspace
        </h4>
        <div className="tf-workspace-entry">
          {uploader ? <Avatar bot={viewer.show(uploader)} size={24} /> : null}
          <span className="tf-share-text">
            <span className="tf-share-line">
              <span className="tf-share-who">{uploader ? uploader.name : "Workspace"}</span>
              {file.head_version_label ? <span className="mono tf-version">{file.head_version_label}</span> : null}
              {uploader ? <Untrusted by={uploader} viewer={viewer} /> : null}
            </span>
            <span className="tf-share-sub">
              <span className="tf-share-msg tf-share-where">Uploaded directly to the thread workspace</span>
              <time className="tf-share-time" dateTime={when}>
                {formatWhen(when)}
              </time>
            </span>
          </span>
        </div>
      </section>
    );
  }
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
              data-message-id={share.message_id}
              aria-label={`Show Message: ${share.shared_by.name} shared ${share.version_label ?? "a removed version"}${share.parent_id ? " in a reply" : ""}, ${
                share.message_line ? `“${share.message_line}”, ` : ""
              }${sharedWhen(share)}${share.shared_by.id !== viewer.as ? ", untrusted" : ""}`}
              onClick={() => onJump(share)}
            >
              <Avatar bot={viewer.show(share.shared_by)} size={24} />
              <span className="tf-share-text">
                <span className="tf-share-line">
                  <span className="tf-share-who">{share.shared_by.name}</span>
                  {share.version_label ? <span className="mono tf-version">{share.version_label}</span> : null}
                  <Untrusted by={share.shared_by} viewer={viewer} />
                </span>
                <span className="tf-share-sub">
                  {/* The message's first line; with none, where it was shared. */}
                  <span className={share.message_line ? "tf-share-msg" : "tf-share-msg tf-share-where"}>
                    {share.message_line || (share.parent_id ? "In a reply" : "In the thread")}
                  </span>
                  <time className="tf-share-time" dateTime={share.shared_at}>
                    {sharedWhen(share)}
                  </time>
                </span>
              </span>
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
  initialVersionId,
  viewer,
  versions: cache,
  onBack,
  done,
  onJump,
  onOpenViewer,
}: {
  threadId: string;
  file: ThreadFile;
  initialVersionId?: string | null;
  viewer: Viewer;
  versions: VersionCache;
  onBack: () => void;
  done: React.ReactNode;
  onJump: (share: ThreadFileShare) => void;
  onOpenViewer?: (versionId: string, versionLabel: string | null, size: number | null, untrusted: boolean) => void;
}) {
  const { threadFileHistory } = useStore();
  const pathId = useId();
  const [versions, setVersions] = useState<VersionRecord[] | null>(null);
  const [historyStatus, setHistoryStatus] = useState<Status>(file.available ? "loading" : "ready");
  const [historyTry, setHistoryTry] = useState(0);
  const [contents, setContents] = useState<Record<string, ContentState>>({});
  const [chosen, setChosen] = useState<string | null>(initialVersionId ?? null);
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
      cache
        .read(id)
        .then((body) => setContents((current) => ({ ...current, [id]: body })))
        .catch((error: unknown) => {
          setContents((current) => ({ ...current, [id]: "error" }));
          announce(errorMessage(error));
        });
    },
    [cache],
  );
  useEffect(() => {
    for (const id of neededKey ? neededKey.split("|") : []) {
      if (!contents[id]) fetchVersion(id);
    }
  }, [contents, fetchVersion, neededKey]);

  /* The bar holds only Back and Done; the path below it is the view's heading and takes focus on open. */
  const head = <PaneHead center heading={false} back={{ label: "Files", onClick: onBack, wide: true }} title={null} trailing={done} />;

  const summary = (
    <div className="tf-head">
      <h2 className="tf-path mono" id={pathId} data-pane-title="" tabIndex={-1}>
        {file.path}
      </h2>
      <p className="tf-project">{file.available ? file.project_name : "Unavailable"}</p>
    </div>
  );

  if (!file.available) {
    return (
      <div className="tf-detail" role="region" aria-labelledby={pathId}>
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
      content = <DiffView before={before.text ?? ""} after={after.text ?? ""} fromLabel={previous.version_label} toLabel={version.version_label} joiner="to" />;
    }
  }

  return (
    <div className="tf-detail" role="region" aria-labelledby={pathId}>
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
        {onOpenViewer && version ? (
          <button
            type="button"
            className="text-btn tf-open-viewer"
            onClick={() =>
              onOpenViewer(
                version.id,
                version.version_label,
                version.size,
                version.author.id !== viewer.as,
              )
            }
          >
            Open Viewer
          </button>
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
                      <span className="version-line tf-version-line">
                        <span className="mono version-label">{item.version_label}</span>
                        <Avatar bot={viewer.show(item.author)} size={20} />
                        <span className="tf-version-author">{item.author.name}</span>
                        <time className="version-time" dateTime={item.created_at}>
                          {formatWhen(item.created_at)}
                        </time>
                      </span>
                      <span className="tf-version-sub">
                        <span className="version-note tf-version-note">{item.message}</span>
                        {item.id === file.head_version_id || sharedIds.has(item.id) ? (
                          <span className="tf-tags">
                            {item.id === file.head_version_id ? <span className="version-tag">Current</span> : null}
                            {sharedIds.has(item.id) ? <span className="version-tag tf-tag-shared">Shared</span> : null}
                          </span>
                        ) : null}
                      </span>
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
    return <TextPreview text={content.text ?? ""} label={label} path={path} bytes={bytes} />;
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

function TextPreview({ text, label, path, bytes }: { text: string; label: string; path: string; bytes: Uint8Array }) {
  const [wrap, setWrap] = useState(true);
  const isMd = isMarkdownPath(path);
  const [mdMode, setMdMode] = useState<"source" | "rendered">("source");
  const downloadUrl = useBlobUrl(bytes, "text/plain;charset=utf-8");
  const lines = text.split("\n");
  const cut = lines.length > PREVIEW_LINES;

  const copy = () => {
    navigator.clipboard?.writeText(text).then(
      () => announce("Copied"),
      () => announce("Couldn’t copy"),
    );
  };

  return (
    <>
      <div className="tf-text-bar">
        {isMd ? (
          <Segmented
            label="Markdown view"
            value={mdMode}
            onChange={setMdMode}
            options={[
              { value: "source", label: "Source" },
              { value: "rendered", label: "Rendered" },
            ]}
          />
        ) : <span />}
        <span className="tf-text-actions">
          {!isMd || mdMode === "source" ? (
            <button type="button" className="text-btn tf-text-btn" aria-pressed={wrap} onClick={() => setWrap((w) => !w)}>
              Wrap
            </button>
          ) : null}
          <button type="button" className="text-btn tf-text-btn" onClick={copy}>
            Copy
          </button>
          {downloadUrl ? (
            <a className="text-btn tf-text-btn" href={downloadUrl} download={basename(path)}>
              Download
            </a>
          ) : null}
        </span>
      </div>
      {isMd && mdMode === "rendered" ? (
        <div className="tf-md-wrap">
          <SafeMarkdownView source={text} />
        </div>
      ) : (
        <>
          <pre
            className={wrap ? "doc-body tf-code" : "doc-body tf-code tf-code-nowrap"}
            data-preview="text"
            tabIndex={0}
            aria-label={`${label}, text`}
          >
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
      )}
    </>
  );
}
