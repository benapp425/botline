"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { announce } from "@/components/announcer";
import { Icon } from "@/components/icons";
import { Segmented, Sep } from "@/components/kit";
import type { VersionContent } from "@/lib/contract";
import { isMarkdownPath, parseMarkdown, type MdBlock, type MdInline } from "@/lib/safe-markdown";
import { base64Bytes, PREVIEW_LINES, previewOf } from "@/ui/data/thread-files";
import { formatBytes } from "@/ui/format";

export type ViewerEntry = {
  fileId: string;
  versionId: string;
  path: string;
  versionLabel: string | null;
  size: number | null;
  untrusted?: boolean;
};

const ZOOM_STEPS = [1, 2, 4] as const;

function basename(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function RenderInlines({ inlines }: { inlines: MdInline[] }) {
  return (
    <>
      {inlines.map((node, idx) => {
        if (node.type === "text") return <span key={idx}>{node.text}</span>;
        if (node.type === "code") return <code key={idx} className="md-code">{node.text}</code>;
        if (node.type === "strong") return <strong key={idx}>{node.text}</strong>;
        if (node.type === "em") return <em key={idx}>{node.text}</em>;
        if (node.type === "image") {
          return (
            <span key={idx} className="md-img-placeholder">
              <Icon name="file" size={14} />
              <span>{node.alt || "Image"}</span>
            </span>
          );
        }
        return (
          <span key={idx} className="md-link-text">
            <span>{node.label}</span>{" "}
            <span className="mono md-link-url">{node.url}</span>
          </span>
        );
      })}
    </>
  );
}

export function SafeMarkdownView({ source }: { source: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <div className="md-view" data-preview="markdown">
      {blocks.map((block: MdBlock, idx: number) => {
        if (block.type === "heading") {
          const Tag = (`h${block.level}`) as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
          return (
            <Tag key={idx} className={`md-h md-h${block.level}`}>
              <RenderInlines inlines={block.inlines} />
            </Tag>
          );
        }
        if (block.type === "paragraph") {
          return (
            <p key={idx} className="md-p">
              <RenderInlines inlines={block.inlines} />
            </p>
          );
        }
        if (block.type === "code") {
          return (
            <pre key={idx} className="md-pre mono">
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.type === "blockquote") {
          return (
            <blockquote key={idx} className="md-quote">
              <RenderInlines inlines={block.inlines} />
            </blockquote>
          );
        }
        if (block.type === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag key={idx} className="md-list">
              {block.items.map((item, i) => (
                <li key={i}>
                  <RenderInlines inlines={item} />
                </li>
              ))}
            </ListTag>
          );
        }
        if (block.type === "table") {
          return (
            <div key={idx} className="md-table-wrap">
              <table className="md-table">
                <thead>
                  <tr>
                    {block.headers.map((cell, c) => (
                      <th key={c}>
                        <RenderInlines inlines={cell} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, c) => (
                        <td key={c}>
                          <RenderInlines inlines={cell} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return <hr key={idx} className="md-hr" />;
      })}
    </div>
  );
}

export function FileViewer({
  items,
  index,
  loadVersion,
  onIndexChange,
  onOpenDetails,
  onClose,
}: {
  items: ViewerEntry[];
  index: number;
  loadVersion: (versionId: string) => Promise<VersionContent>;
  onIndexChange: (next: number) => void;
  onOpenDetails?: (entry: ViewerEntry) => void;
  onClose: () => void;
}) {
  const item = items[index] ?? items[0];
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; content: VersionContent | null }>({
    status: "loading",
    content: null,
  });
  const [retryCount, setRetryCount] = useState(0);
  const [zoom, setZoom] = useState<number>(0); // 0 = Fit, 1 = 100%, 2 = 200%, 4 = 400%
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [wrap, setWrap] = useState(true);
  const [mdMode, setMdMode] = useState<"rendered" | "source">("rendered");
  const dragging = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const hasSiblings = items.length > 1;
  const pdfSupported =
    typeof navigator === "undefined" || typeof navigator.pdfViewerEnabled === "undefined"
      ? true
      : navigator.pdfViewerEnabled;

  useEffect(() => {
    setZoom(0);
    setPan({ x: 0, y: 0 });
    setMdMode("rendered");
  }, [index, item?.versionId]);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!item) return;
    let live = true;
    setState({ status: "loading", content: null });
    loadVersion(item.versionId)
      .then((content) => {
        if (live) setState({ status: "ready", content });
      })
      .catch(() => {
        if (live) setState({ status: "error", content: null });
      });
    return () => {
      live = false;
    };
  }, [item, loadVersion, retryCount]);

  const decoded = useMemo(() => {
    if (!state.content) return null;
    const bytes = base64Bytes(state.content.content_base64);
    const preview = previewOf(bytes, state.content.text);
    return { bytes, preview };
  }, [state.content]);

  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!decoded) {
      setBlobUrl(null);
      return;
    }
    const mime =
      decoded.preview.kind === "image"
        ? decoded.preview.mime
        : decoded.preview.kind === "pdf"
          ? "application/pdf"
          : decoded.preview.kind === "text"
            ? "text/plain;charset=utf-8"
            : "application/octet-stream";
    const next = URL.createObjectURL(new Blob([decoded.bytes as BlobPart], { type: mime }));
    setBlobUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [decoded]);

  const zoomIn = useCallback(() => {
    setZoom((current) => {
      if (current === 0) return ZOOM_STEPS[0];
      const next = ZOOM_STEPS.find((step) => step > current);
      return next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
    });
  }, []);

  const zoomOut = useCallback(() => {
    setZoom((current) => {
      if (current <= ZOOM_STEPS[0]) {
        setPan({ x: 0, y: 0 });
        return 0;
      }
      const lower = [...ZOOM_STEPS].reverse().find((step) => step < current);
      return lower ?? 0;
    });
  }, []);

  const resetFit = useCallback(() => {
    setZoom(0);
    setPan({ x: 0, y: 0 });
  }, []);

  const prev = useCallback(() => {
    if (!hasSiblings) return;
    onIndexChange((index - 1 + items.length) % items.length);
  }, [hasSiblings, index, items.length, onIndexChange]);

  const next = useCallback(() => {
    if (!hasSiblings) return;
    onIndexChange((index + 1) % items.length);
  }, [hasSiblings, index, items.length, onIndexChange]);

  const kind = decoded?.preview.kind ?? null;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (kind === "image") {
        if (event.key === "+" || event.key === "=") {
          event.preventDefault();
          zoomIn();
          return;
        }
        if (event.key === "-") {
          event.preventDefault();
          zoomOut();
          return;
        }
        if (event.key === "0") {
          event.preventDefault();
          resetFit();
          return;
        }
        if (zoom > 0) {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            setPan((p) => ({ x: p.x + 40, y: p.y }));
            return;
          }
          if (event.key === "ArrowRight") {
            event.preventDefault();
            setPan((p) => ({ x: p.x - 40, y: p.y }));
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setPan((p) => ({ x: p.x, y: p.y + 40 }));
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setPan((p) => ({ x: p.x, y: p.y - 40 }));
            return;
          }
        }
      }
      if (hasSiblings && event.key === "ArrowLeft") {
        event.preventDefault();
        prev();
      } else if (hasSiblings && event.key === "ArrowRight") {
        event.preventDefault();
        next();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasSiblings, kind, next, onClose, prev, resetFit, zoom, zoomIn, zoomOut]);

  if (!item) return null;

  const versionText = state.content?.version.version_label ?? item.versionLabel;
  const sizeBytes = state.content?.version.size ?? item.size;
  const downloadName = basename(item.path);
  const isMarkdown = kind === "text" && isMarkdownPath(item.path);
  const zoomLabel = zoom === 0 ? "Fit" : `${zoom * 100}%`;

  const copyText = () => {
    const text = state.content?.text;
    if (text === null || text === undefined) return;
    navigator.clipboard?.writeText(text).then(
      () => announce("Copied"),
      () => announce("Couldn’t copy"),
    );
  };

  return (
    <div className="viewer-overlay" role="dialog" aria-modal="true" aria-label={`Viewer for ${item.path}`}>
      <header className="viewer-head">
        <div className="viewer-title-group">
          <div className="viewer-title-line">
            <span className="viewer-name mono" title={item.path}>
              {item.path}
            </span>
            {versionText ? (
              <>
                <Sep />
                <span className="viewer-ver mono">{versionText}</span>
              </>
            ) : null}
          </div>
          {item.untrusted ? <span className="untrusted viewer-untrusted">Untrusted</span> : null}
        </div>
        <div className="viewer-controls">
          {kind === "image" ? (
            <>
              <button type="button" className="icon-btn" aria-label="Zoom Out" onClick={zoomOut} disabled={zoom === 0}>
                <Icon name="minus" size={16} />
              </button>
              <button
                type="button"
                className="text-btn viewer-fit"
                onClick={zoom === 0 ? () => setZoom(1) : resetFit}
                aria-label={zoom === 0 ? "Actual Size" : "Fit to Window"}
              >
                {zoomLabel}
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Zoom In"
                onClick={zoomIn}
                disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
              >
                <Icon name="plus" size={16} />
              </button>
            </>
          ) : null}
          {kind === "text" ? (
            <>
              {isMarkdown ? (
                <Segmented
                  label="Markdown view"
                  value={mdMode}
                  onChange={setMdMode}
                  options={[
                    { value: "rendered", label: "Rendered" },
                    { value: "source", label: "Source" },
                  ]}
                />
              ) : null}
              {!isMarkdown || mdMode === "source" ? (
                <button type="button" className="text-btn" aria-pressed={wrap} onClick={() => setWrap((w) => !w)}>
                  Wrap
                </button>
              ) : null}
              <button type="button" className="text-btn" onClick={copyText}>
                Copy
              </button>
            </>
          ) : null}
          {onOpenDetails ? (
            <button
              type="button"
              className="text-btn"
              onClick={() => {
                onClose();
                onOpenDetails(item);
              }}
            >
              Details
            </button>
          ) : null}
          {blobUrl ? (
            <a className="text-btn viewer-download" href={blobUrl} download={downloadName}>
              Download
            </a>
          ) : null}
          <button ref={closeRef} type="button" className="text-btn viewer-close" aria-label="Close Viewer" onClick={onClose}>
            Done
          </button>
        </div>
      </header>

      <div
        className="viewer-stage"
        data-kind={kind ?? "loading"}
        data-zoomed={zoom > 0 ? "true" : "false"}
        onWheel={(event) => {
          if (kind !== "image" || (!event.ctrlKey && !event.metaKey)) return;
          event.preventDefault();
          if (event.deltaY < 0) zoomIn();
          else zoomOut();
        }}
        onPointerDown={(event) => {
          if (kind !== "image" || zoom === 0) return;
          dragging.current = { startX: event.clientX, startY: event.clientY, origX: pan.x, origY: pan.y };
          (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const drag = dragging.current;
          if (!drag) return;
          setPan({ x: drag.origX + (event.clientX - drag.startX), y: drag.origY + (event.clientY - drag.startY) });
        }}
        onPointerUp={() => {
          dragging.current = null;
        }}
        onPointerCancel={() => {
          dragging.current = null;
        }}
      >
        {hasSiblings ? (
          <button type="button" className="icon-btn viewer-nav viewer-prev" aria-label="Previous File" onClick={prev}>
            <Icon name="chevron-left" size={20} />
          </button>
        ) : null}

        {state.status === "loading" ? (
          <div className="viewer-loading" role="status" aria-label="Loading file">
            <span className="skeleton viewer-skel" />
          </div>
        ) : state.status === "error" || !state.content || !decoded ? (
          <div className="tf-binary viewer-card">
            <p className="tf-binary-title">Couldn’t Load This File</p>
            <button type="button" className="text-btn" onClick={() => setRetryCount((n) => n + 1)}>
              Retry
            </button>
          </div>
        ) : decoded.preview.kind === "image" ? (
          <div className="viewer-img-box">
            {blobUrl ? (
              <img
                className="viewer-img"
                src={blobUrl}
                alt={`Preview of ${item.path}`}
                draggable={false}
                style={
                  zoom > 0
                    ? { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, maxWidth: "none", maxHeight: "none" }
                    : undefined
                }
                onDoubleClick={() => {
                  if (zoom === 0) setZoom(2);
                  else resetFit();
                }}
              />
            ) : null}
          </div>
        ) : decoded.preview.kind === "pdf" ? (
          pdfSupported && blobUrl ? (
            <iframe className="viewer-pdf" src={blobUrl} title={`Preview of ${item.path}`} />
          ) : (
            <div className="tf-binary viewer-card">
              <span className="empty-icon" aria-hidden="true">
                <Icon name="file" size={24} />
              </span>
              <p className="tf-binary-title">Open This PDF to Read It</p>
              {sizeBytes !== null ? <p className="tf-binary-body">{formatBytes(sizeBytes)}</p> : null}
              {blobUrl ? (
                <a className="btn-primary" href={blobUrl} download={downloadName}>
                  Download PDF
                </a>
              ) : null}
            </div>
          )
        ) : decoded.preview.kind === "text" ? (
          isMarkdown && mdMode === "rendered" ? (
            <div className="viewer-md-scroll">
              <div className="viewer-md-col">
                <SafeMarkdownView source={state.content.text ?? ""} />
              </div>
            </div>
          ) : (
            (() => {
              const lines = (state.content.text ?? "").split("\n");
              const cut = lines.length > PREVIEW_LINES;
              return (
                <div className="viewer-text-scroll">
                  <pre
                    className={wrap ? "doc-body viewer-code" : "doc-body viewer-code viewer-code-nowrap"}
                    data-preview="text"
                    tabIndex={0}
                    aria-label={`${item.path}, text`}
                  >
                    {(cut ? lines.slice(0, PREVIEW_LINES) : lines).map((line, idx) => (
                      <span key={idx} className="doc-line">
                        <span className="doc-num" aria-hidden="true">
                          {idx + 1}
                        </span>
                        <span>{line || " "}</span>
                      </span>
                    ))}
                  </pre>
                  {cut ? (
                    <p className="tf-note viewer-cut-note">
                      Showing the first {PREVIEW_LINES.toLocaleString("en-US")} of {lines.length.toLocaleString("en-US")} lines.
                    </p>
                  ) : null}
                </div>
              );
            })()
          )
        ) : (
          <div className="tf-binary viewer-card" data-preview="binary">
            <span className="empty-icon" aria-hidden="true">
              <Icon name="file" size={24} />
            </span>
            <p className="tf-binary-title">Can’t Preview This File</p>
            <p className="tf-binary-body">
              {sizeBytes !== null ? <span className="tf-size">{formatBytes(sizeBytes)}</span> : null}
              <span>Previews cover text, code, markdown, images and PDFs.</span>
            </p>
            {blobUrl ? (
              <a className="btn-primary" href={blobUrl} download={downloadName}>
                Download
              </a>
            ) : null}
          </div>
        )}

        {hasSiblings ? (
          <button type="button" className="icon-btn viewer-nav viewer-next" aria-label="Next File" onClick={next}>
            <Icon name="chevron-right" size={20} />
          </button>
        ) : null}
      </div>

      {hasSiblings ? (
        <footer className="viewer-foot">
          <span className="viewer-counter">{index + 1} of {items.length}</span>
        </footer>
      ) : null}
    </div>
  );
}
