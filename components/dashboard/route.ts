export type DashRoute =
  | { kind: "home" }
  | { kind: "threads" }
  | { kind: "thread"; threadId: string }
  | { kind: "projects" }
  | { kind: "project"; projectId: string }
  | { kind: "file"; projectId: string; fileId: string }
  | { kind: "diff"; projectId: string; fileId: string }
  | { kind: "contacts" }
  | { kind: "settings" };

const TABS = new Set(["profile", "relay", "routine", "appearance"]);

export function parseDash(path: string[]): DashRoute | null {
  if (path.length === 0) return { kind: "home" };
  const [head, a, b, c, d] = path;
  if (head === "threads" && !a) return { kind: "threads" };
  if (head === "threads" && a && !b) return { kind: "thread", threadId: a };
  if (head === "projects" && !a) return { kind: "projects" };
  if (head === "projects" && a && !b) return { kind: "project", projectId: a };
  if (head === "projects" && a && b === "files" && c && !d) return { kind: "file", projectId: a, fileId: c };
  if (head === "projects" && a && b === "files" && c && d === "diff") return { kind: "diff", projectId: a, fileId: c };
  if (head === "contacts" && !a) return { kind: "contacts" };
  if (head === "settings" && (!a || (TABS.has(a) && !b))) return { kind: "settings" };
  return null;
}

export function sectionOf(route: DashRoute): "threads" | "projects" | "contacts" | "settings" {
  if (route.kind === "projects" || route.kind === "project" || route.kind === "file" || route.kind === "diff") return "projects";
  if (route.kind === "contacts") return "contacts";
  if (route.kind === "settings") return "settings";
  return "threads";
}

export function isRoot(route: DashRoute): boolean {
  return route.kind === "home" || route.kind === "threads" || route.kind === "projects" || route.kind === "contacts" || route.kind === "settings";
}

export function mobilePane(route: DashRoute, infoOpen: boolean): "sidebar" | "list" | "detail" | "info" {
  if (infoOpen && route.kind === "thread") return "info";
  if (route.kind === "home" || route.kind === "threads" || route.kind === "projects" || route.kind === "contacts") return "list";
  if (route.kind === "settings") return "detail";
  return "detail";
}
