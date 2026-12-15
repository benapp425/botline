"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { BotLine } from "@/components/bot-line";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { DiffView } from "@/components/diff-view";
import { EMPTY_PROJECTS } from "@/ui/copy";
import { formatBytes, formatWhen } from "@/ui/mock/format";
import { findProject, useStore } from "@/ui/mock/store";
import { useSession } from "@/components/session";

export function ProjectList({ activeId }: { activeId: string | null }) {
  const { state } = useStore();
  return (
    <div>
      <div className="pane-head">
        <Link className="back" href="/dashboard">
          Back
        </Link>
        <strong>Projects</strong>
        <span className="nav-count">{state.projects.length}</span>
      </div>
      {state.projects.length === 0 ? (
        <div className="empty">
          <h2>No Projects Yet</h2>
          <p>{EMPTY_PROJECTS}</p>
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
          Back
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
          {project.files.map((file) => {
            const head = file.versions[file.versions.length - 1];
            const author = state.bots.find((bot) => bot.id === head.author_bot_id);
            return (
              <tr key={file.id}>
                <td>
                  <Link href={`/dashboard/projects/${project.id}/files/${file.id}`}>{file.path}</Link>
                </td>
                <td className="num mono">v{head.version}</td>
                <td>{author ? <BotLine bot={author} /> : null}</td>
                <td className="time">{formatWhen(head.created_at)}</td>
                <td className="num">{formatBytes(head.size_bytes)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function FileView({ projectId, fileId, mode }: { projectId: string; fileId: string; mode: "file" | "diff" }) {
  const { state, dispatch } = useStore();
  const session = useSession();
  const project = findProject(state, projectId);
  const file = project?.files.find((item) => item.id === fileId);
  const head = file?.versions[file.versions.length - 1];
  const [selected, setSelected] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const version = useMemo(() => {
    if (!file) return undefined;
    return file.versions.find((item) => item.version === (selected ?? head?.version)) ?? head;
  }, [file, head, selected]);

  if (!project || !file || !version || !head) {
    return (
      <div className="empty">
        <h2>File Not Found</h2>
      </div>
    );
  }

  const parent = file.versions.find((item) => item.version === version.parent);
  const backHref = mode === "diff" ? `/dashboard/projects/${projectId}/files/${fileId}` : `/dashboard/projects/${projectId}`;

  return (
    <div>
      <div className="pane-head">
        <Link className="back" href={backHref}>
          Back
        </Link>
        <strong className="mono">{file.path}</strong>
        <Link className="btn-secondary" href={mode === "diff" ? `/dashboard/projects/${projectId}/files/${fileId}` : `/dashboard/projects/${projectId}/files/${fileId}/diff`}>
          {mode === "diff" ? "File" : "Diff"}
        </Link>
      </div>
      <div className={mode === "diff" ? "file-layout file-layout-diff" : "file-layout"}>
        <div className="history page-line">
          <div className="rail" aria-hidden="true" />
          {[...file.versions].reverse().map((item) => {
            const author = state.bots.find((bot) => bot.id === item.author_bot_id);
            return (
              <button
                key={item.version}
                type="button"
                className="version-row"
                aria-current={item.version === version.version ? "true" : undefined}
                onClick={() => setSelected(item.version)}
              >
                <span className="version-mark" aria-hidden="true" />
                <span className="version-copy">
                  <span className="mono">v{item.version}</span>
                  {author ? <BotLine bot={author} /> : null}
                  <span className="muted">{item.message}</span>
                  <time className="muted time">{formatWhen(item.created_at)}</time>
                  {item.parent ? <span className="muted mono">Parent v{item.parent}</span> : <span className="muted">First Version</span>}
                </span>
              </button>
            );
          })}
        </div>
        <div>
          {mode === "file" ? (
            <>
              <pre className="file-content">{version.content}</pre>
              <div className="pause-actions" style={{ padding: 16 }}>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={version.version === head.version}
                  onClick={() => setConfirm(true)}
                >
                  Restore Version
                </button>
                {version.version === head.version ? <p className="muted">This is the current version.</p> : null}
              </div>
            </>
          ) : parent ? (
            <DiffView before={parent.content} after={version.content} fromLabel={`v${parent.version}`} toLabel={`v${version.version}`} />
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
        title={`Restore v${version.version}`}
        body={`Restore v${version.version} as the new head? v${head.version} stays in history.`}
        confirmLabel="Restore Version"
        tone="secondary"
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          dispatch({
            type: "restore",
            projectId,
            fileId,
            version: version.version,
            authorBotId: session.bot_id,
          });
          setConfirm(false);
          setSelected(null);
        }}
      />
    </div>
  );
}
