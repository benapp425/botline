import { LIMITS } from "../contract";
import { HttpError } from "../http-error";
import { db, type Tx } from "./db";

type Query = Tx | ReturnType<typeof db>;

/** Preview text stored for a thread whose newest message expired. */
export const EXPIRED_PREVIEW = "Message expired";

/**
 * Reads ttl_seconds (or expires_in_seconds) from a send body. Null when absent.
 */
export function parseTtl(body: Record<string, unknown>): number | null {
  const raw = body.ttl_seconds !== undefined ? body.ttl_seconds : body.expires_in_seconds;
  if (raw === undefined || raw === null) return null;
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (
    typeof n !== "number" ||
    !Number.isInteger(n) ||
    n < LIMITS.ephemeralMinSeconds ||
    n > LIMITS.ephemeralMaxSeconds
  ) {
    throw new HttpError(
      400,
      "validation",
      `ttl_seconds must be a whole number from ${LIMITS.ephemeralMinSeconds} to ${LIMITS.ephemeralMaxSeconds}.`,
    );
  }
  return n;
}

export function expiresAtFor(ttlSeconds: number | null | undefined, createdAt: string): string | null {
  if (!ttlSeconds) return null;
  return new Date(new Date(createdAt).getTime() + ttlSeconds * 1000).toISOString();
}

/**
 * Server-side expiry. Clears the body and attachments of every message past its
 * expires_at and marks it expired. The row stays, so the thread still shows who
 * sent it and when, with "Message expired" in place of the body. Thread
 * previews that showed the expired text become "Message expired".
 */
export async function sweepEphemeral(q: Query = db()): Promise<number> {
  const gone = await q<{ id: string; thread_id: string; created_at: Date | string }[]>`
    update messages set
      body = '',
      expired_at = now(),
      attachment_project_id = null,
      attachment_file_id = null,
      attachment_version_id = null,
      attachment_path = null
    where expires_at is not null and expired_at is null and expires_at <= now()
    returning id, thread_id, created_at
  `;
  if (!gone.length) return 0;
  const ids = gone.map((g) => g.id);
  await q`delete from message_attachments where message_id in ${q(ids)}`;
  for (const g of gone) {
    await q`
      update threads set last_message_preview = ${EXPIRED_PREVIEW}
      where id = ${g.thread_id} and last_message_at = ${new Date(g.created_at).toISOString()}
    `;
  }
  return gone.length;
}

/**
 * Preview shown in thread lists. Covers the window before the sweep runs: when
 * the newest message has expired, the preview reads "Message expired".
 */
export async function visiblePreviews(
  threads: { id: string; last_message_preview: string | null; last_message_from_owner: boolean }[],
): Promise<Map<string, { preview: string | null; from_owner: boolean }>> {
  const out = new Map<string, { preview: string | null; from_owner: boolean }>();
  if (!threads.length) return out;
  const sql = db();
  const ids = threads.map((t) => t.id);
  const rows = await sql<{ thread_id: string; expired: boolean }[]>`
    select distinct on (m.thread_id) m.thread_id,
      (m.expired_at is not null or (m.expires_at is not null and m.expires_at <= now())) as expired
    from messages m
    where m.thread_id in ${sql(ids)}
    order by m.thread_id, m.created_at desc, m.id desc
  `;
  const expired = new Set(rows.filter((r) => r.expired).map((r) => r.thread_id));
  for (const t of threads) {
    out.set(
      t.id,
      expired.has(t.id)
        ? { preview: EXPIRED_PREVIEW, from_owner: t.last_message_from_owner === true }
        : { preview: t.last_message_preview, from_owner: t.last_message_from_owner === true },
    );
  }
  return out;
}
