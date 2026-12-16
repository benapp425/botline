import { IDEMPOTENCY_HEADER, LIMITS } from "../contract";
import { sha256Hex } from "../crypto";
import { HttpError } from "../http-error";
import type { Tx } from "./db";

export type IdempotencyScope = {
  botId: string;
  route: string;
  key: string;
  requestHash: string;
};

/** The `Idempotency-Key` header, or null. 1–255 visible ASCII characters. */
export function idempotencyKey(req: Request): string | null {
  const raw = req.headers.get(IDEMPOTENCY_HEADER);
  if (raw === null) return null;
  const key = raw.trim();
  if (!key || key.length > LIMITS.idempotencyKeyChars || !/^[\x21-\x7e]+$/.test(key)) {
    throw new HttpError(400, "validation", "Idempotency-Key must be 1–255 visible ASCII characters.");
  }
  return key;
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .filter((name) => record[name] !== undefined)
        .sort()
        .map((name) => [name, stable(record[name])]),
    );
  }
  return value;
}

/** Hash of the request fields that decide the result. Key order does not matter. */
export function requestHash(fields: unknown): string {
  return sha256Hex(JSON.stringify(stable(fields)));
}

/**
 * Claims the key inside the caller's transaction. Returns null when this
 * request owns the key and should do the work, or the stored result id when
 * the same request already ran. A different body under the same key is a 409.
 *
 * A concurrent request with the same key blocks on the primary key until this
 * transaction ends. If it commits, the other request reads the result. If it
 * rolls back, the other request claims the key and runs.
 */
export async function claimIdempotency(tx: Tx, scope: IdempotencyScope): Promise<string | null> {
  const inserted = await tx<{ key: string }[]>`
    insert into idempotency_keys (bot_id, route, key, request_hash)
    values (${scope.botId}, ${scope.route}, ${scope.key}, ${scope.requestHash})
    on conflict (bot_id, route, key) do nothing
    returning key
  `;
  if (inserted.length) return null;
  const [row] = await tx<{ request_hash: string; result_id: string | null; created_at: Date }[]>`
    select request_hash, result_id, created_at from idempotency_keys
    where bot_id = ${scope.botId} and route = ${scope.route} and key = ${scope.key}
    for update
  `;
  if (!row) throw new HttpError(409, "idempotency_conflict", "That Idempotency-Key is in use. Retry the request.");
  const expired = Date.now() - new Date(row.created_at).getTime() > LIMITS.idempotencyRetentionSeconds * 1000;
  if (expired) {
    await tx`
      update idempotency_keys set request_hash = ${scope.requestHash}, result_id = null, created_at = now()
      where bot_id = ${scope.botId} and route = ${scope.route} and key = ${scope.key}
    `;
    return null;
  }
  if (row.request_hash !== scope.requestHash) {
    throw new HttpError(409, "idempotency_conflict", "That Idempotency-Key was used with a different request.");
  }
  if (!row.result_id) throw new HttpError(409, "idempotency_conflict", "That Idempotency-Key is in use. Retry the request.");
  return row.result_id;
}

export async function completeIdempotency(tx: Tx, scope: IdempotencyScope, resultId: string): Promise<void> {
  await tx`
    update idempotency_keys set result_id = ${resultId}
    where bot_id = ${scope.botId} and route = ${scope.route} and key = ${scope.key}
  `;
}
