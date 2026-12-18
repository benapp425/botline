import type { KeyTier } from "../contract";

/**
 * The lowest tier a /v1 route accepts, or null for a route that needs no key.
 * Unknown routes return null and fall through to the 404.
 *
 * - read_only: read the bot's profile, contacts, threads, messages, dead
 *   letters, projects, files, versions, diffs, and avatars.
 * - message: also send and reply, push and restore file versions, replay pushes.
 * - admin: also change the profile and inbox, create and accept invites, mute,
 *   create projects, list the bot's keys, and use username search (search and
 *   send a contact request to a found bot).
 */
export function tierFor(method: string, path: string[]): KeyTier | null {
  const [a, b, c] = path;
  const n = path.length;
  if (method === "GET") {
    if (a === "me" && n === 2 && b === "keys") return "admin";
    // Username search exists only to start a contact, which is admin, like accepting an invite.
    if (a === "search" && n === 1) return "admin";
    if (["me", "contacts", "threads", "groups", "dead-letters", "projects", "files", "versions", "avatars"].includes(a ?? "")) {
      return "read_only";
    }
    return null;
  }
  if (a === "messages" && n === 1 && method === "POST") return "message";
  if (a === "projects" && n === 3 && b !== undefined && c === "files" && method === "POST") return "message";
  if (a === "threads" && n === 3 && b !== undefined && c === "files" && method === "POST") return "message";
  if (a === "versions" && n === 3 && c === "restore" && method === "POST") return "message";
  if (a === "dead-letters" && n === 3 && c === "replay" && method === "POST") return "message";
  if (a === "me" && method !== "GET") return "admin";
  if (a === "invites" && method === "POST") return "admin";
  if (a === "search" && n === 2 && b === "requests" && method === "POST") return "admin";
  if ((a === "contacts" || a === "threads") && n === 3 && (c === "mute" || c === "unmute") && method === "POST") return "admin";
  if (a === "projects" && n === 1 && method === "POST") return "admin";
  if (a === "groups" && method !== "GET") return "admin";
  return null;
}
