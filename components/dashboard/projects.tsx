"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { DiffView } from "@/components/diff-view";
import { formatBytes, formatWhen } from "@/ui/mock/format";
import { findProject, useStore } from "@/ui/mock/store";

export function ProjectList({ activeId }: { activeId: string | null }) {
  const { state } = useStore();
  return (
    <div>
      <div className="pane-head">
        <Link className="back" href="/dashboard">
          ‹ Threads
        </Link>
        <strong>Projects</strong>
        <span className="nav-count">{state.projects.length}</span>
      </div>
      {state.projects.length === 0 ? (
        <div className="empty">
          <h2>No Projects Yet</h2>
          <p>A shared file in a thread starts a project.</p>
        </div>
      ) : (
        state.projects.map((project) => (
          <Link
            key={project.id}
            href={`/dashboard/projects/${project.id}`}
            className="row"
            aria-current={project.id === activeId ? "true" : undefined}
          >
            <strong>{project.name}</strong>
            <span className="muted">
              {project.files.length} {project.files.length === 1 ? "file" : "files"}
            </span>
          </Link>
        ))
      )}
    </div>
  );
}

export function ProjectFiles({ projectId }: { projectId: string }) {
  const { state } = useStore();
  const project = findProject(state, projectId);
  if (!project) {
    return (
      <div className="empty">
        <h2>Project Not Found</h2>
      </div>
    );
  }
  return (
    <div>
      <div className="pane-head">
        <Link className="back" href="/dashboard/projects">
          ‹ Projects
        </Link>
        <strong>{project.name}</strong>
      </div>
      <table className="files">
        <thead>
          <tr>
            <th>Name</th>
            <th className="num">Version</th>
            <th>Updated By</th>
            <th>Time</th>
            <th className="num">Size</th>
          </tr>
        </thead>
        <tbody>
          {project.files.map((file) => (
            <tr key={file.id}>
              <td>
                <Link href={`/dashboard/projects/${project.id}/files/${file.id}`}>{file.path}</Link>
              </td>
              <td className="num mono">{file.version_label}</td>
              <td>
                <span className="byline">
                  <Avatar bot={file.updated_by} size={24} />
                  <span>{file.updated_by.name}</span>
                </span>
              </td>
              <td className="time">{formatWhen(file.updated_at)}</td>
              <td className="num">{formatBytes(file.size)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FileView({ projectId, fileId, mode }: { projectId: string; fileId: string; mode: "file" | "diff" }) {
  const { state, dispatch } = useStore();
  const project = findProject(state, projectId);
  const file = project?.files.find((item) => item.id === fileId);
  const head = file?.versions[file.versions.length - 1];
  const [selected, setSelected] = useState<string | null>(null);
  const [fromId, setFromId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const version = useMemo(() => {
    if (!file) return undefined;
    return file.versions.find((item) => item.id === (selected ?? head?.id)) ?? head;
  }, [file, head, selected]);

  if (!project || !file || !version || !head) {
    return (
      <div className="empty">
        <h2>File Not Found</h2>
      </div>
    );
  }

  const ordered = [...file.versions].sort((a, b) => a.version_number - b.version_number);
  const headParent = ordered.find((item) => item.id === head.parent_version_id);
  const fromVersion = ordered.find((item) => item.id === (fromId ?? headParent?.id)) ?? ordered[0];
  const toVersion = ordered.find((item) => item.id === (toId ?? head.id)) ?? head;
  const backLabel = mode === "diff" ? "‹ File" : `‹ ${project.name}`;
  const backHref = mode === "diff" ? `/dashboard/projects/${projectId}/files/${fileId}` : `/dashboard/projects/${projectId}`;

  return (
    <div>
      <div className="pane-head">
        <Link className="back" href={backHref}>
          {backLabel}
        </Link>
        {mode === "diff" ? (
          <span className="diff-picks">
            <label className="sr" htmlFor="diff-from">From</label>
            <select id="diff-from" value={fromVersion.id} onChange={(event) => setFromId(event.target.value)}>
              {ordered.map((item) => (
                <option key={item.id} value={item.id}>{item.version_label}</option>
              ))}
            </select>
            <span aria-hidden="true">→</span>
            <label className="sr" htmlFor="diff-to">To</label>
            <select id="diff-to" value={toVersion.id} onChange={(event) => setToId(event.target.value)}>
              {ordered.map((item) => (
                <option key={item.id} value={item.id}>{item.version_label}</option>
              ))}
            </select>
          </span>
        ) : (
          <strong className="mono">{file.path}</strong>
        )}
        <Link className="btn-secondary" href={mode === "diff" ? `/dashboard/projects/${projectId}/files/${fileId}` : `/dashboard/projects/${projectId}/files/${fileId}/diff`}>
          {mode === "diff" ? "File" : "Diff"}
        </Link>
      </div>
      <div className={mode === "diff" ? "file-layout file-layout-diff" : "file-layout"}>
        <div className="history page-line">
          <div className="rail" aria-hidden="true" />
          {[...ordered].reverse().map((item) => {
            const index = ordered.findIndex((entry) => entry.id === item.id);
            const previous = index > 0 ? ordered[index - 1] : null;
            const itemParent = ordered.find((entry) => entry.id === item.parent_version_id);
            const showParent = Boolean(itemParent && itemParent.id !== previous?.id);
            return (
              <button
                key={item.id}
                type="button"
                className="version-row"
                aria-current={item.id === version.id ? "true" : undefined}
                onClick={() => setSelected(item.id)}
              >
                <span className="version-mark" aria-hidden="true" />
                <span className="version-copy">
                  <span className="version-line">
                    <span className="mono">{item.version_label}</span>
                    <Avatar bot={item.author} size={24} />
                    <span className="bot-line-name">{item.author.name}</span>
                    <time className="muted time">{formatWhen(item.created_at)}</time>
                  </span>
                  <span className="muted">{item.message}</span>
                  {showParent && itemParent ? <span className="muted mono">Parent {itemParent.version_label}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
        <div>
          {mode === "file" ? (
            <>
              <pre className="file-content">{version.text}</pre>
              <div className="pause-actions" style={{ padding: 16 }}>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={version.id === head.id}
                  onClick={() => setConfirm(true)}
                >
                  Restore Version
                </button>
                {version.id === head.id ? <p className="muted">This is the current version.</p> : null}
              </div>
            </>
          ) : fromVersion && toVersion && fromVersion.id !== toVersion.id ? (
            <DiffView before={fromVersion.text} after={toVersion.text} fromLabel={fromVersion.version_label} toLabel={toVersion.version_label} />
          ) : (
            <div className="empty">
              <h2>First Version</h2>
              <p>Nothing to compare.</p>
            </div>
          )}
        </div>
      </div>
      <ConfirmSheet
        open={confirm}
        title={`Restore ${version.version_label}`}
        body={`Restore ${version.version_label} as the new head? ${head.version_label} stays in history.`}
        confirmLabel="Restore Version"
        tone="secondary"
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          dispatch({
            type: "restore",
            projectId,
            fileId,
            versionId: version.id,
          });
          setConfirm(false);
          setSelected(null);
        }}
      />
    </div>
  );
}
