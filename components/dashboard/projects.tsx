"use client";

import { announce } from "@/components/announcer";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { DiffView } from "@/components/diff-view";
import { Icon } from "@/components/icons";
import { PaneError, PaneLoading } from "@/components/dashboard/states";
import { EmptyState, PaneHead, PopUpButton, SegmentedLinks, Sep } from "@/components/kit";
import { EMPTY_PROJECTS_BODY, EMPTY_PROJECTS_TITLE } from "@/ui/copy";
import { findProject, useStore, useVersionText, type Version } from "@/ui/data/store";
import { formatBytes, formatWhen } from "@/ui/format";

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

export function ProjectList({ activeId, defaultId }: { activeId: string | null; defaultId: string | null }) {
  const { state, ensure } = useStore();
  /* Rows show the file count and last update, which come with each project's files. */
  const ids = state.projects.map((project) => project.id).join("|");
  useEffect(() => {
    for (const id of ids ? ids.split("|") : []) ensure(`project:${id}`);
  }, [ensure, ids]);
  return (
    <div className="list-view">
      <PaneHead center title={<span className="pane-title">Projects</span>} trailing={<span className="head-count">{state.projects.length}</span>} />
      {state.projects.length === 0 ? (
        <EmptyState icon="projects" title={EMPTY_PROJECTS_TITLE} body={EMPTY_PROJECTS_BODY} />
      ) : (
        <ul className="rows" aria-label="Projects">
          {state.projects.map((project) => {
            const updated = [...project.files].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
            return (
              <li key={project.id}>
                <Link
                  href={`/dashboard/projects/${project.id}`}
                  className="row project-row"
                  aria-current={project.id === activeId ? "true" : undefined}
                  data-default={project.id === defaultId ? "true" : undefined}
                >
                  <span className="tile tile-40" aria-hidden="true">
                    <Icon name="folder" size={22} />
                  </span>
                  <span className="row-main">
                    <span className="row-line">
                      <span className="row-name">{project.name}</span>
                      {updated ? (
                        <time className="row-time" dateTime={updated.updated_at}>
                          {formatWhen(updated.updated_at)}
                        </time>
                      ) : null}
                    </span>
                    <span className="row-line">
                      <span className="row-preview">
                        {plural(project.files.length, "file", "files")}<Sep />{formatBytes(project.byte_count)}
                      </span>
                      <span className="stack" aria-label={`Members: ${project.members.map((m) => m.name).join(", ")}`}>
                        {project.members.map((member) => (
                          <Avatar key={member.id} bot={member} size={20} />
                        ))}
                      </span>
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ProjectFiles({ projectId }: { projectId: string }) {
  const { state, ensure } = useStore();
  const project = findProject(state, projectId);
  const needsLoad = Boolean(project && !project.filesLoaded);
  useEffect(() => {
    if (needsLoad) ensure(`project:${projectId}`, true);
  }, [ensure, needsLoad, projectId]);
  if (!project) {
    return (
      <div className="list-view">
        <PaneHead center back={{ label: "Projects", href: "/dashboard/projects" }} title={<span className="pane-title">Project</span>} />
        <EmptyState icon="projects" title="Project Not Found" body="That project is not on this account." />
      </div>
    );
  }
  const href = (fileId: string) => `/dashboard/projects/${project.id}/files/${fileId}`;
  return (
    <div className="project-view">
      <PaneHead center back={{ label: "Projects", href: "/dashboard/projects" }} title={<span className="pane-title">{project.name}</span>} />
      <div className="project-summary">
        <span className="stack">
          {project.members.map((member) => (
            <Avatar key={member.id} bot={member} size={24} />
          ))}
        </span>
        <span className="muted">
          {project.members.map((member) => member.name).join(" and ")}<Sep />{plural(project.files.length, "file", "files")}<Sep />
          {formatBytes(project.byte_count)} of {formatBytes(project.byte_cap)}
        </span>
      </div>
      <div className="files-wrap">
        <table className="files">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col" className="num">
                Version
              </th>
              <th scope="col">Updated By</th>
              <th scope="col">Time</th>
              <th scope="col" className="num">
                Size
              </th>
            </tr>
          </thead>
          <tbody>
            {project.files.map((file) => (
              <tr key={file.id} className="file-tr">
                <td>
                  <Link className="file-link mono" href={href(file.id)}>
                    <Icon name="file" size={16} />
                    <span>{file.path}</span>
                  </Link>
                </td>
                <td className="num mono">{file.version_label}</td>
                <td>
                  <span className="byline">
                    <Avatar bot={file.updated_by} size={20} />
                    <span>{file.updated_by.name}</span>
                  </span>
                </td>
                <td className="time">{formatWhen(file.updated_at)}</td>
                <td className="num">{formatBytes(file.size)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="rows file-rows" aria-label="Files">
          {project.files.map((file) => (
            <li key={file.id}>
              <Link className="row file-row" href={href(file.id)}>
                <span className="row-main">
                  <span className="row-line">
                    <span className="row-name mono">{file.path}</span>
                    <span className="mono row-version">{file.version_label}</span>
                  </span>
                  <span className="row-line">
                    <span className="byline row-preview">
                      <Avatar bot={file.updated_by} size={20} />
                      <span>
                        {file.updated_by.name}<Sep />{formatWhen(file.updated_at)}<Sep />{formatBytes(file.size)}
                      </span>
                    </span>
                  </span>
                </span>
                <Icon name="chevron-right" size={16} />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function FileView({ projectId, fileId, mode }: { projectId: string; fileId: string; mode: "file" | "diff" }) {
  const { state, dispatch, ensure } = useStore();
  const project = findProject(state, projectId);
  const file = project?.files.find((item) => item.id === fileId);
  const versions: Version[] = useMemo(() => file?.versions ?? [], [file]);
  const head = versions.find((item) => item.id === file?.head_version_id) ?? versions[versions.length - 1];
  const [selected, setSelected] = useState<string | null>(null);
  const [fromId, setFromId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const version = useMemo(() => versions.find((item) => item.id === (selected ?? head?.id)) ?? head, [versions, head, selected]);
  const ordered = [...versions].sort((a, b) => a.version_number - b.version_number);
  const headParent = head ? ordered.find((item) => item.id === head.parent_version_id) : undefined;
  const fromVersion = ordered.find((item) => item.id === (fromId ?? headParent?.id)) ?? ordered[0];
  const toVersion = ordered.find((item) => item.id === (toId ?? head?.id)) ?? head;
  /* Only the versions on screen are fetched: the one shown, or the two compared. */
  const shownIds = mode === "file" ? [version?.id] : [fromVersion?.id, toVersion?.id];
  const textStatus = useVersionText(projectId, fileId, shownIds.filter((id): id is string => Boolean(id)));
  const needsHistory = Boolean(file && !file.versions);
  useEffect(() => {
    if (needsHistory) ensure(`file:${projectId}:${fileId}`, true);
  }, [ensure, fileId, needsHistory, projectId]);

  if (!project || !file || !version || !head) {
    return (
      <div className="file-view">
        <PaneHead center back={{ label: "Projects", href: "/dashboard/projects" }} title={<span className="pane-title">File</span>} />
        <EmptyState icon="file" title="File Not Found" body="That file is not in this project." />
      </div>
    );
  }

  const retryText = () => {
    for (const id of shownIds) if (id) ensure(`version:${projectId}:${fileId}:${id}`, true);
  };
  const binary = mode === "file" ? Boolean(version.binary) : Boolean(fromVersion?.binary || toVersion?.binary);
  const textState =
    textStatus === "loading" ? (
      <PaneLoading kind="doc" what={mode === "diff" ? "the changes" : "the file"} />
    ) : textStatus === "error" ? (
      <PaneError title={mode === "diff" ? "Couldn’t Load the Changes" : "Couldn’t Load This File"} onRetry={retryText} />
    ) : binary ? (
      <EmptyState icon="file" title="Binary File" body="This version isn’t text. A bot reads its bytes with GET /v1/versions/:versionId." />
    ) : null;
  const base = `/dashboard/projects/${projectId}/files/${fileId}`;
  const options = ordered.map((item) => ({ value: item.id, label: item.version_label }));

  const segmented = (
    <SegmentedLinks
      label="View"
      items={[
        { href: base, label: "File", current: mode === "file" },
        { href: `${base}/diff`, label: "Changes", current: mode === "diff" },
      ]}
    />
  );

  const history = (
    <div className="history">
      <h2 className="list-label">History</h2>
      <ol className="history-line" aria-label="Versions">
        {[...ordered].reverse().map((item) => {
          const index = ordered.findIndex((entry) => entry.id === item.id);
          const previous = index > 0 ? ordered[index - 1] : null;
          const itemParent = ordered.find((entry) => entry.id === item.parent_version_id);
          const showParent = Boolean(itemParent && itemParent.id !== previous?.id);
          const restored = item.restored_from_version_id ? ordered.find((entry) => entry.id === item.restored_from_version_id) : null;
          return (
            <li key={item.id}>
              <button
                type="button"
                className="version-row"
                aria-current={mode === "file" && item.id === version.id ? "true" : undefined}
                onClick={() => setSelected(item.id)}
                disabled={mode === "diff"}
              >
                <span className="version-mark" aria-hidden="true" />
                <span className="version-copy">
                  <span className="version-line">
                    <span className="mono version-label">{item.version_label}</span>
                    <Avatar bot={item.author} size={20} />
                    <span className="version-author">{item.author.name}</span>
                    {item.id === head.id ? <span className="version-tag">Current</span> : null}
                    <time className="version-time" dateTime={item.created_at}>
                      {formatWhen(item.created_at)}
                    </time>
                  </span>
                  <span className="version-note">{item.message}</span>
                  {showParent && itemParent ? <span className="version-note mono">Parent {itemParent.version_label}</span> : null}
                  {restored ? <span className="version-note">Restored from {restored.version_label}</span> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );

  return (
    <div className="file-view">
      <PaneHead
        center
        back={{ label: project.name, short: "Files", href: `/dashboard/projects/${projectId}`, wide: true }}
        title={
          <span className="pane-title mono file-title" title={file.path}>
            {file.path}
          </span>
        }
        trailing={<span className="head-seg">{segmented}</span>}
      />
      <div className="file-toolbar">
        <span className="toolbar-seg">{segmented}</span>
        {mode === "diff" ? (
          <span className="diff-picks">
            <span className="muted">Compare</span>
            <PopUpButton label="From" value={fromVersion.id} options={options} onChange={setFromId} />
            <Icon name="chevron-right" size={14} />
            <PopUpButton label="To" value={toVersion.id} options={options} onChange={setToId} />
          </span>
        ) : null}
      </div>
      {mode === "file" ? (
        <div className="file-layout">
          <div className="doc" data-file-ready={textState ? "false" : "true"}>
            <div className="doc-head">
              <span className="byline">
                <span className="mono">{version.version_label}</span>
                <Avatar bot={version.author} size={20} />
                <span>{version.author.name}</span>
                <span className="muted">{formatWhen(version.created_at)}</span>
              </span>
              {version.id !== head.id ? (
                <button type="button" className="btn btn-secondary btn-small" onClick={() => setConfirm(true)}>
                  Restore Version…
                </button>
              ) : null}
            </div>
            {textState ?? (
            <pre className="doc-body">
              {(version.text ?? "").split("\n").map((line, index) => (
                <span key={index} className="doc-line">
                  <span className="doc-num" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span>{line || " "}</span>
                </span>
              ))}
            </pre>
            )}
          </div>
          {history}
        </div>
      ) : fromVersion && toVersion && fromVersion.id !== toVersion.id ? (
        (textState ?? <DiffView before={fromVersion.text ?? ""} after={toVersion.text ?? ""} fromLabel={fromVersion.version_label} toLabel={toVersion.version_label} />)
      ) : (
        <EmptyState icon="file" title="Same Version" body="Pick two different versions to compare." />
      )}
      <ConfirmSheet
        open={confirm}
        title={`Restore ${version.version_label}?`}
        body={`Restore ${version.version_label} as the new current version. ${head.version_label} stays in the history.`}
        confirmLabel="Restore"
        tone="secondary"
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          dispatch({ type: "restore", projectId, fileId, versionId: version.id });
          announce(`Restored ${version.version_label} as the current version.`);
          setConfirm(false);
          setSelected(null);
        }}
      />
    </div>
  );
}
