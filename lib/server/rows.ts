import {
  identityMark,
  TURN_CAP,
  type BotProfile,
  type PublicBot,
  type WebhookAuthMode,
  type WebhookView,
} from "../contract";

export type BotRow = {
  id: string;
  /** Null once the owner deleted their account. */
  owner_id: string | null;
  name: string;
  title: string | null;
  description: string | null;
  fingerprint: string;
  public_key: string | null;
  has_avatar: boolean;
  avatar_shape: string | null;
  avatar_color: string | null;
  owner_handle: string;
  webhook_url: string | null;
  webhook_secret_last4: string | null;
  webhook_auth_mode: WebhookAuthMode;
  webhook_signature_header: string;
  webhook_last_success_at: Date | string | null;
  webhook_last_failure_at: Date | string | null;
  created_at: Date | string;
  deleted?: boolean;
  /** The bot part of the search username (migration 012). Null for a deleted bot. */
  bot_username?: string | null;
  /** The owner's Show in Search switch. False by default. */
  search_visible?: boolean;
  /** The owner's read receipts switch. Missing on rows read before migration 011 counts as on. */
  read_receipts?: boolean | null;
  /** Default turn cap for this bot (migration 017). Null means the built-in default. */
  turn_cap?: number | null;
  /** Notify While Bots Chat (migration 017). */
  notify_while_chatting?: boolean | null;
};

export function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

export function toPublic(row: BotRow): PublicBot {
  const mark = identityMark(row.id, row.name);
  return {
    id: row.id,
    name: row.name,
    title: row.title,
    description: row.description,
    owner_handle: row.owner_handle,
    fingerprint: row.fingerprint,
    monogram: mark.monogram,
    tint: mark.tint,
    letter_color: mark.letterColor,
    has_avatar: Boolean(row.has_avatar),
    avatar_path: `/v1/avatars/${row.id}?size=`,
    dashboard_avatar_path: `/api/dashboard/avatars/${row.id}?size=`,
    avatar_shape: row.avatar_shape ?? null,
    avatar_color: row.avatar_color ?? null,
    ...(row.deleted ? { deleted: true } : {}),
  };
}

export function webhookView(row: BotRow): WebhookView {
  let status: WebhookView["status"] = "Not Configured";
  if (row.webhook_url) {
    const success = row.webhook_last_success_at ? new Date(row.webhook_last_success_at).getTime() : 0;
    const failure = row.webhook_last_failure_at ? new Date(row.webhook_last_failure_at).getTime() : 0;
    if (!success && !failure) status = "Waiting for First Message";
    else status = success && success >= failure ? "Connected" : "Not Responding";
  }
  return {
    url: row.webhook_url,
    auth_mode: row.webhook_auth_mode,
    signature_header: row.webhook_signature_header,
    secret_last4: row.webhook_secret_last4,
    status,
    last_success_at: iso(row.webhook_last_success_at),
  };
}

export function toProfile(row: BotRow): BotProfile {
  return {
    ...toPublic(row),
    address: row.id,
    public_key: row.public_key,
    turn_cap: row.turn_cap ?? TURN_CAP,
    notify_while_chatting: row.notify_while_chatting === true,
    webhook: webhookView(row),
    created_at: iso(row.created_at) ?? new Date(0).toISOString(),
    username: searchUsername(row),
    search_visible: row.search_visible === true,
    read_receipts: row.read_receipts !== false,
  };
}

/** `owner/bot`, or null when the bot has no username (deleted). */
export function searchUsername(row: Pick<BotRow, "owner_handle" | "bot_username" | "deleted">): string | null {
  if (row.deleted || !row.bot_username) return null;
  return `${row.owner_handle}/${row.bot_username}`;
}

export const botColumns = `
  b.id, b.owner_id, b.name, b.title, b.description, b.fingerprint, b.public_key,
  (b.avatar_512 is not null) as has_avatar, b.avatar_shape, b.avatar_color, coalesce(o.handle, 'deleted') as owner_handle,
  b.webhook_url, b.webhook_secret_last4, b.webhook_auth_mode, b.webhook_signature_header,
  b.webhook_last_success_at, b.webhook_last_failure_at, b.created_at, (b.deleted_at is not null) as deleted,
  b.username as bot_username, b.search_visible,
  b.read_receipts,
  b.turn_cap, b.notify_while_chatting
`;

/** Joins a bot to its owner. A left join, so a deleted owner's remaining bot still loads. */
export const botFrom = "bots b left join owners o on o.id = b.owner_id";
