"use client";

import { Icon } from "@/components/icons";
import { Sep } from "@/components/kit";
import type { AttachmentView } from "@/lib/contract";
import { formatBytes } from "@/ui/format";

function basename(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function versionText(att: AttachmentView): string {
  return att.version_label ?? att.version_id.replace(/^.*_(\d+)$/, "v$1");
}

function isImageAttachment(att: AttachmentView): boolean {
  if (att.mime_type) {
    return att.mime_type === "image/png" || att.mime_type === "image/jpeg" || att.mime_type === "image/gif" || att.mime_type === "image/webp";
  }
  return /\.(png|jpe?g|gif|webp)$/i.test(att.path);
}

function isPdfAttachment(att: AttachmentView): boolean {
  if (att.mime_type) return att.mime_type === "application/pdf";
  return /\.pdf$/i.test(att.path);
}

function isTextAttachment(att: AttachmentView): boolean {
  if (att.mime_type) return att.mime_type.startsWith("text/");
  return /\.(txt|md|markdown|json|csv|ts|tsx|js|jsx|py|sh|yml|yaml|sql|css|html|svg|xml|log)$/i.test(att.path);
}

function previewUrl(att: AttachmentView, viewerAs: string): string {
  const params = new URLSearchParams({ as: viewerAs, version_id: att.version_id });
  return `/api/dashboard/files/${encodeURIComponent(att.file_id)}/preview?${params.toString()}`;
}

export function AttachmentStrip({
  attachments,
  viewerAs,
  demo,
  untrusted,
  onOpen,
}: {
  attachments: AttachmentView[];
  viewerAs: string;
  demo?: boolean;
  untrusted?: boolean;
  onOpen: (attachment: AttachmentView, siblings: AttachmentView[], untrusted: boolean) => void;
}) {
  if (attachments.length === 0) return null;

  const images = attachments.filter(isImageAttachment);
  const docs = attachments.filter((att) => !isImageAttachment(att));

  // Single non-image document keeps the existing .chip look, opening the full-window viewer on click.
  if (attachments.length === 1 && docs.length === 1) {
    const att = docs[0]!;
    const ver = versionText(att);
    return (
      <button
        type="button"
        className="chip"
        aria-label={`${basename(att.path)}, ${ver}`}
        onClick={() => onOpen(att, attachments, Boolean(untrusted))}
      >
        <Icon name="file" size={14} />
        <span className="mono">
          <span>{att.path}</span>
          <Sep />
          <span>{ver}</span>
        </span>
      </button>
    );
  }

  const visibleImages = images.slice(0, 4);
  const extraImages = Math.max(0, images.length - 4);
  const gridKind = images.length === 1 ? "1" : images.length === 2 ? "2" : images.length === 3 ? "3" : "4";

  return (
    <div className="msg-files">
      {images.length === 1 ? (
        (() => {
          const img = images[0]!;
          const ver = versionText(img);
          return (
            <div className="msg-img-single">
              <button
                type="button"
                className="msg-img-btn"
                aria-label={`${basename(img.path)}, ${ver}, image`}
                onClick={() => onOpen(img, attachments, Boolean(untrusted))}
              >
                {!demo && viewerAs ? (
                  <img className="msg-img-thumb" src={previewUrl(img, viewerAs)} alt="" loading="lazy" decoding="async" />
                ) : (
                  <span className="msg-img-fallback">
                    <Icon name="file" size={20} />
                  </span>
                )}
              </button>
              <span className="msg-img-cap mono">
                <span>{basename(img.path)}</span>
                <Sep />
                <span>{ver}</span>
              </span>
            </div>
          );
        })()
      ) : images.length > 1 ? (
        <div className="msg-img-grid" data-count={gridKind}>
          {visibleImages.map((img, idx) => {
            const ver = versionText(img);
            const showMore = idx === 3 && extraImages > 0;
            return (
              <button
                key={`${img.file_id}-${img.version_id}-${idx}`}
                type="button"
                className="msg-img-tile"
                aria-label={
                  showMore
                    ? `${basename(img.path)}, ${ver}, image, plus ${extraImages} more`
                    : `${basename(img.path)}, ${ver}, image`
                }
                onClick={() => onOpen(img, attachments, Boolean(untrusted))}
              >
                {!demo && viewerAs ? (
                  <img src={previewUrl(img, viewerAs)} alt="" loading="lazy" decoding="async" />
                ) : (
                  <span className="msg-img-fallback">
                    <Icon name="file" size={20} />
                  </span>
                )}
                {showMore ? <span className="msg-img-more">+{extraImages}</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {docs.length > 0 ? (
        <div className="msg-doc-list">
          {docs.map((doc, idx) => {
            const ver = versionText(doc);
            const pdf = isPdfAttachment(doc);
            const text = !pdf && isTextAttachment(doc);
            const name = basename(doc.path);
            return (
              <button
                key={`${doc.file_id}-${doc.version_id}-${idx}`}
                type="button"
                className="msg-doc-row"
                aria-label={`${name}, ${ver}${pdf ? ", PDF" : ""}`}
                onClick={() => onOpen(doc, attachments, Boolean(untrusted))}
              >
                <span className="tile tf-tile msg-doc-tile" data-kind={pdf ? "pdf" : text ? "text" : "file"} aria-hidden="true">
                  <Icon name={text ? "lines" : "file"} size={16} />
                  {pdf ? <span className="tf-tile-tag">PDF</span> : null}
                </span>
                <span className="msg-doc-text">
                  <span className="msg-doc-name mono" title={doc.path}>
                    {doc.path}
                  </span>
                  <span className="msg-doc-meta">
                    <span className="mono">{ver}</span>
                    {doc.size !== null && doc.size !== undefined ? <span>{formatBytes(doc.size)}</span> : null}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
