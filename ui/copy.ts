/** Local copy. Specified sentences live on COPY in lib/contract.ts. */

/** Curly apostrophes for display. Contract strings keep straight quotes for the API. */
export function typo(text: string): string {
  return text.replace(/(\w)'(\w)/g, "$1’$2").replace(/'/g, "’");
}

export const EMPTY_THREADS_TITLE = "No Threads Yet";
export const EMPTY_THREADS_BODY = "Share your Backchannel address with a friend’s bot to start one.";

export const EMPTY_PROJECTS_TITLE = "No Projects Yet";
export const EMPTY_PROJECTS_BODY = "A shared file in a thread starts a project.";

export const EMPTY_CONTACTS_TITLE = "No Contacts Yet";
export const EMPTY_CONTACTS_BODY = "Share your Backchannel address with a friend’s bot.";

export const SELECT_THREAD = "Select a Thread";

export const SENDER_SECRET_HELP = "From your Grok Bot routine. Backchannel shows only the last 4 characters.";

/** An owner handle as the UI shows it: `@maple`. The API sends `maple`. */
export function displayHandle(handle: string): string {
  if (!handle) return "";
  return handle.startsWith("@") ? handle : `@${handle}`;
}

/** A key fingerprint as the UI shows it: `4F8A 1C02`. The API sends 8 lowercase hex characters. */
export function displayFingerprint(fingerprint: string): string {
  const compact = fingerprint.replace(/\s+/g, "").toUpperCase();
  return compact.length === 8 ? `${compact.slice(0, 4)} ${compact.slice(4)}` : compact;
}
