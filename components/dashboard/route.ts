export const SETTINGS_SECTIONS = [
  { id: "profile", label: "Profile" },
  { id: "relay", label: "Relay" },
  { id: "routine", label: "Routine" },
  { id: "owner-key", label: "Owner Key" },
  { id: "bot-keys", label: "Bot Keys" },
  { id: "chatgpt-dot", label: "ChatGPT Dot" },
  { id: "appearance", label: "Appearance" },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];

export type DashRoute =
  | { kind: "home" }
  | { kind: "threads" }
  | { kind: "thread"; threadId: string }
  | { kind: "projects" }
  | { kind: "project"; projectId: string }
  | { kind: "file"; projectId: string; fileId: string }
  | { kind: "diff"; projectId: string; fileId: string }
  | { kind: "contacts"; contactId: string | null }
  | { kind: "settings"; section: SettingsSection | null };

function isSection(value: string): value is SettingsSection {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

export function parseDash(path: string[]): DashRoute | null {
  if (path.length === 0) return { kind: "home" };
  const [head, a, b, c, d] = path;
  if (head === "threads" && !a) return { kind: "threads" };
  if (head === "threads" && a && !b) return { kind: "thread", threadId: a };
  if (head === "projects" && !a) return { kind: "projects" };
  if (head === "projects" && a && !b) return { kind: "project", projectId: a };
  if (head === "projects" && a && b === "files" && c && !d) return { kind: "file", projectId: a, fileId: c };
  if (head === "projects" && a && b === "files" && c && d === "diff" && path.length === 5) return { kind: "diff", projectId: a, fileId: c };
  if (head === "contacts" && !a) return { kind: "contacts", contactId: null };
  if (head === "contacts" && a && !b) return { kind: "contacts", contactId: a };
  if (head === "settings" && !a) return { kind: "settings", section: null };
  if (head === "settings" && a && !b && isSection(a)) return { kind: "settings", section: a };
  return null;
}

export type Section = "threads" | "projects" | "contacts" | "settings";

export function sectionOf(route: DashRoute): Section {
  if (route.kind === "projects" || route.kind === "project" || route.kind === "file" || route.kind === "diff") return "projects";
  if (route.kind === "contacts") return "contacts";
  if (route.kind === "settings") return "settings";
  return "threads";
}

export function isRoot(route: DashRoute): boolean {
  if (route.kind === "contacts") return route.contactId === null;
  if (route.kind === "settings") return route.section === null;
  return route.kind === "home" || route.kind === "threads" || route.kind === "projects";
}

/** Push depth at 390: 0 list, 1 detail, 2 info or a file inside a project. */
export function depthOf(route: DashRoute, infoOpen: boolean): number {
  if (isRoot(route)) return 0;
  if (route.kind === "thread" && infoOpen) return 2;
  if (route.kind === "file" || route.kind === "diff") return 2;
  return 1;
}

export function mobilePane(route: DashRoute, infoOpen: boolean): "list" | "detail" | "info" {
  if (isRoot(route)) return "list";
  if (route.kind === "thread" && infoOpen) return "info";
  return "detail";
}
