/**
 * Backchannel's own line icons. 24 grid, 1.6 stroke, round caps.
 * Drawn for Backchannel. Not copied from any icon set or app.
 */
import type { SVGProps } from "react";

export type IconName =
  | "threads"
  | "projects"
  | "contacts"
  | "settings"
  | "chevron-right"
  | "corner-down-right"
  | "chevron-left"
  | "chevron-updown"
  | "arrow-up"
  | "more"
  | "info"
  | "check"
  | "copy"
  | "file"
  | "files"
  | "lines"
  | "folder"
  | "person"
  | "relay"
  | "routine"
  | "key"
  | "keys"
  | "appearance"
  | "external"
  | "minus"
  | "plus"
  | "pause"
  | "warning"
  | "search"
  | "clock";

const PATHS: Record<IconName, string> = {
  clock: "M12 4.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM12 8v4.2l2.8 1.8",
  threads: "M4.5 6.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H11l-4.5 3.5V16.5h0a2 2 0 0 1-2-2z",
  projects: "M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
  contacts:
    "M9 11a3.25 3.25 0 1 0 0-6.5A3.25 3.25 0 0 0 9 11zM3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5M15.5 4.8a3.1 3.1 0 0 1 0 6M17.5 14.8c1.7.6 2.7 2.2 3 4.7",
  settings:
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 3.5v2.2M12 18.3v2.2M20.5 12h-2.2M5.7 12H3.5M18 6l-1.6 1.6M7.6 16.4 6 18M18 18l-1.6-1.6M7.6 7.6 6 6",
  "chevron-right": "M9.5 6l6 6-6 6",
  "corner-down-right": "M6.5 4.5v6a2 2 0 0 0 2 2h9M14 9l3.5 3.5L14 16",
  "chevron-left": "M14.5 6l-6 6 6 6",
  "chevron-updown": "M8.5 9.5 12 6l3.5 3.5M8.5 14.5 12 18l3.5-3.5",
  "arrow-up": "M12 19V5.5M6.5 11 12 5.5l5.5 5.5",
  more: "M6 12h.01M12 12h.01M18 12h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5.5M12 7.6h.01",
  check: "M5.5 12.5 10 17l8.5-9.5",
  copy: "M9 9.5a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 19 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 9 18.5zM15 5.5A1.5 1.5 0 0 0 13.5 4h-7A1.5 1.5 0 0 0 5 5.5v9A1.5 1.5 0 0 0 6.5 16",
  file: "M7 3.5h6.5L18.5 8.5v10.5a1.5 1.5 0 0 1-1.5 1.5H7a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 7 3.5zM13.5 3.5v5h5",
  // A paper clip: the files attached in a thread. Distinct from Copy's two sheets.
  files: "M15.5 7.5 9 14a1.75 1.75 0 0 0 2.5 2.5l7-7a3.75 3.75 0 0 0-5.3-5.3l-7.2 7.2a5.75 5.75 0 0 0 8.1 8.1L19.5 14",
  // Text and code in the Files list: lines of uneven length, no page around them.
  lines: "M5 6.5h14M5 10.5h10M5 14.5h14M5 18.5h7",
  folder: "M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
  person: "M12 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5",
  relay: "M12 3.5v17M12 7.5a1.5 1.5 0 1 0 0-.01M12 16.5a1.5 1.5 0 1 0 0-.01M6 12h3M15 12h3",
  routine: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 7.5V12l3 2",
  key: "M14.5 13.5a4.5 4.5 0 1 0-4-4.4L3.5 16v3.5H7V17h2.5v-2.5H12z M16 8h.01",
  // Key with a small badge: the extra keys a bot can hold, distinct from the single owner key.
  keys: "M12.5 12.5a3.75 3.75 0 1 0-3.4-3.7L3.5 14.4v3.1H6.4v-2h2v-2h1.9z M13.6 7.4h.01 M15.5 15.2h5 M18 12.7v5",
  appearance: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 3.5v17",
  external: "M10 5.5H6.5a1.5 1.5 0 0 0-1.5 1.5v10.5A1.5 1.5 0 0 0 6.5 19H17a1.5 1.5 0 0 0 1.5-1.5V14M13.5 4.5h6v6M19.5 4.5 11 13",
  minus: "M6 12h12",
  plus: "M12 6v12M6 12h12",
  pause: "M9.5 6.5v11M14.5 6.5v11",
  warning: "M12 4 3.5 19h17zM12 10v4M12 16.8h.01",
  // A magnifier: a lens and a short handle, for search fields.
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.3 15.3 20 20",
};

export function Icon({ name, size = 20, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  const fillAppearance = name === "appearance";
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 2.6 : name === "arrow-up" ? 2.1 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="icon"
      {...rest}
    >
      <path d={PATHS[name]} />
      {fillAppearance ? <path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none" /> : null}
    </svg>
  );
}
