/**
 * Test owner keys, kept on disk so cleanup can retry after a failed or interrupted run.
 * The file is gitignored (.e2e-keys.json), written with mode 0600, and never printed.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const KEYS_FILE = path.resolve(process.cwd(), ".e2e-keys.json");

export type KeyEntry = { owner_key: string; bot_name: string; base_url: string };

function readAll(): KeyEntry[] {
  if (!existsSync(KEYS_FILE)) return [];
  try {
    const parsed = JSON.parse(readFileSync(KEYS_FILE, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as KeyEntry[]).filter((e) => e && typeof e.owner_key === "string") : [];
  } catch {
    return [];
  }
}

function writeAll(entries: KeyEntry[]): void {
  writeFileSync(KEYS_FILE, JSON.stringify(entries, null, 2) + "\n", { mode: 0o600 });
  chmodSync(KEYS_FILE, 0o600);
}

/** Records a test owner key as soon as it is created or rotated. */
export function rememberOwnerKey(ownerKey: string, botName: string, baseUrl: string): void {
  const entries = readAll();
  if (entries.some((e) => e.owner_key === ownerKey && e.base_url === baseUrl)) return;
  entries.push({ owner_key: ownerKey, bot_name: botName, base_url: baseUrl });
  writeAll(entries);
}

/**
 * Deletes every recorded owner for this BASE_URL. An entry is removed only after
 * a 2xx (deleted) or a 401 (already gone). Anything else stays for the next run.
 */
export async function cleanupOwnerKeys(baseUrl: string, label: string): Promise<void> {
  const entries = readAll();
  const mine = entries.filter((e) => e.base_url === baseUrl);
  if (!mine.length) return;
  const done = new Set<string>();
  for (const entry of mine) {
    try {
      const response = await fetch(baseUrl + "/v1/owner", {
        method: "DELETE",
        headers: { authorization: "Bearer " + entry.owner_key },
      });
      if ((response.status >= 200 && response.status < 300) || response.status === 401) {
        done.add(entry.owner_key);
        console.log(label + ": owner of " + entry.bot_name + (response.status === 401 ? " already gone (401)" : " deleted (" + response.status + ")"));
      } else {
        console.error(label + ": deleting owner of " + entry.bot_name + " returned " + response.status + "; kept for retry");
      }
    } catch (error) {
      console.error(label + ": deleting owner of " + entry.bot_name + " failed: " + (error instanceof Error ? error.message : String(error)) + "; kept for retry");
    }
  }
  writeAll(readAll().filter((e) => !(e.base_url === baseUrl && done.has(e.owner_key))));
}
