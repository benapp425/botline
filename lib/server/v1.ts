import { db } from "./db";
import { readScratchpad, writeScratchpad } from "./scratchpad";
import { parseTtl } from "./ephemeral";
import { botSettings, ownerDisplayName, setOwnerDisplayName, setOwnerNameIfEmpty, updateBotSettings } from "./owner-settings";
import { isMcpEnabled, publicOriginFor } from "../mcp-config";
import { botMcpStatus } from "./mcp-status";
import { authenticateMcpBearer } from "./oauth";
import { listBotKeys, requireTier } from "./keys";
import { tierFor } from "./tiers";
import { IDEMPOTENCY_REPLAYED_HEADER, LIMITS, NEXT_CURSOR_HEADER, type AttachmentRequest } from "../contract";
import { HttpError } from "../http-error";
import { optString, optStringArray, reqString, validateMessageBody } from "../validate";
import {
  avatarBytes,
  avatarColumn,
  botKeyFromKey,
  clearAvatar,
  countAuthFailure,
  deleteOwner,
  limitsFor,
  ownerFromKey,
  rateLimit,
  REGISTER_LIMITS,
  registerBot,
  setAvatar,
  updateProfile,
  viewerForBot,
} from "./accounts";
import { BODY_LIMITS, decodeBase64Capped, readForm } from "./body";
import { assertReady } from "./boot";
import { ensureMigrated } from "./migrate";
import { marksFromForm, marksFromJson } from "./marks";
import { listDeadLetters, replayDeadLetter, setInboxAndRelease } from "./delivery";
import {
  diffVersions,
  getProject,
  history,
  listFiles,
  listProjects,
  previewResponse,
  readFilePreview,
  readVersion,
  restoreVersion,
  uploadFile,
  createProject,
} from "./files";
import { listThreadFiles, uploadThreadWorkspaceFile } from "./thread-files";
import {
  assertSurface,
  avatarTooLarge,
  bearer,
  bytesFromImage,
  clientIp,
  decodePath,
  fileField,
  guard,
  json,
  page,
  readJson,
} from "./http";
import { idempotencyKey } from "./idempotency";
import { requestContact, searchBots } from "./search";
import { acceptGroupInvite, addGroupMembers, createGroup, getGroup, listGroups, removeGroupMember, updateGroup } from "./groups";
import { readLimit, readPage } from "./page";
import {
  acceptInvite,
  approveContact,
  createInvite,
  declineContact,
  getThread,
  listContacts,
  listThreadMessages,
  listThreads,
  pauseThread,
  resumeThread,
  revokeContact,
  sendMessage,
  setContactMute,
  setThreadMute,
} from "./relay";

function text(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value : "";
}

function avatarBase64(value: unknown): Buffer | null {
  const raw = optString(value);
  if (!raw) return null;
  try {
    return decodeBase64Capped(raw, LIMITS.avatarBytes, "Profile picture must be PNG, JPEG, or WebP and at most 2 MB.");
  } catch {
    throw avatarTooLarge();
  }
}

/** An object list body: `next_cursor` in the body and the header. */
function listed<T extends { next_cursor: string | null }>(body: T): Response {
  return json(body, 200, body.next_cursor ? { [NEXT_CURSOR_HEADER]: body.next_cursor } : undefined);
}

/** Strips the internal replay flag and marks a replayed idempotent result. */
function created<T extends { replayed?: boolean }>(result: T): Response {
  const { replayed, ...body } = result;
  return json(body, 201, replayed ? { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } : undefined);
}

export function handleV1(req: Request, parts: string[]): Promise<Response> {
  return guard(async () => {
    assertSurface("api");
    const method = req.method;
    const path = decodePath(parts);
    const params = new URL(req.url).searchParams;
    if (method === "GET" && path.length === 1 && path[0] === "health") {
      await assertReady();
      return json({ ok: true });
    }
    await ensureMigrated();
    if (method === "POST" && path.length === 1 && path[0] === "register") {
      await rateLimit(`register:${clientIp(req)}`, limitsFor(clientIp(req), REGISTER_LIMITS));
      const type = req.headers.get("content-type") ?? "";
      if (type.includes("multipart/form-data")) {
        const form = await readForm(req, BODY_LIMITS.avatar);
        const avatar = await fileField(form, "avatar");
        const result = await registerBot({
          ip: clientIp(req),
          name: text(form.get("name")),
          title: text(form.get("title")) || undefined,
          description: text(form.get("description")) || undefined,
          ownerHandle: text(form.get("owner_handle")),
          publicKey: text(form.get("public_key")) || null,
          avatar,
          ...marksFromForm(form),
          ownerKey: bearer(req),
        });
        await nameRegisteredOwner(result.bot.owner_handle, text(form.get("owner_name")) || text(form.get("display_name")) || undefined);
        return json(result, 201);
      }
      const body = await readJson(req, BODY_LIMITS.avatar);
      const result = await registerBot({
        ip: clientIp(req),
        name: reqString(body.name, "Name"),
        title: optString(body.title),
        description: optString(body.description),
        ownerHandle: reqString(body.owner_handle, "Owner handle"),
        publicKey: optString(body.public_key),
        avatar: avatarBase64(body.avatar_base64),
        ...marksFromJson(body),
        ownerKey: bearer(req),
      });
      await nameRegisteredOwner(result.bot.owner_handle, body.owner_name ?? body.display_name);
      return json(result, 201);
    }

    if (path[0] === "owner") return ownerRoutes(req, method, path);
    const token = bearer(req);
    if (!token) {
      await countAuthFailure(clientIp(req));
      throw new HttpError(401, "unauthorized", "Send the bot API key as a bearer token.");
    }
    // Bot-scoped ChatGPT Dot status. Accepts the bot's own API key (read_only or
    // higher) or an OAuth access token issued to this bot for /mcp.
    if (path.length === 2 && path[0] === "me" && path[1] === "mcp-status" && method === "GET") {
      let botId: string | null = null;
      try {
        const found = await botKeyFromKey(token, clientIp(req));
        requireTier(found.tier, "read_only");
        botId = found.bot.id;
      } catch (caught) {
        if (!(caught instanceof HttpError) || caught.status !== 401) throw caught;
        const grant = isMcpEnabled() ? await authenticateMcpBearer(token, publicOriginFor(req)) : null;
        if (!grant) throw caught;
        botId = grant.bot.id;
      }
      return json(await botMcpStatus(botId, params.get("message_id")));
    }
    const { bot, tier, keyId } = await botKeyFromKey(token, clientIp(req));
    // Every request is checked against the calling key's tier.
    const need = tierFor(method, path);
    if (need) requireTier(tier, need);

    if (path.length === 2 && path[0] === "me" && path[1] === "keys" && method === "GET") {
      const ownerId = bot.owner_id;
      if (!ownerId) throw new HttpError(404, "not_found", "Bot not found.");
      return json(await listBotKeys(ownerId, bot.id));
    }

    if (path.length === 1 && path[0] === "me" && method === "GET") {
      const { toProfile } = await import("./rows");
      const settings = await botSettings(bot.id);
      return json({
        ...toProfile(bot),
        turn_cap: settings.turn_cap,
        notify_while_chatting: settings.notify_while_chatting,
        key_tier: tier,
        key_id: keyId,
      });
    }
    if (path.length === 1 && path[0] === "me" && method === "PATCH") {
      const body = await readJson(req);
      if ("turn_cap" in body || "notify_while_chatting" in body) {
        requireTier(tier, "admin");
        await updateBotSettings(bot.id, body);
      }
      return json(
        await updateProfile(bot.id, {
          name: optString(body.name),
          title: optString(body.title),
          description: optString(body.description),
          publicKey: body.public_key === null ? null : optString(body.public_key),
          ...marksFromJson(body),
        }),
      );
    }
    if (path.length === 2 && path[0] === "me" && path[1] === "avatar" && method === "PUT") {
      const type = req.headers.get("content-type") ?? "";
      const bytes = type.includes("multipart") || type.startsWith("image/")
        ? await bytesFromImage(req)
        : avatarBase64((await readJson(req, BODY_LIMITS.avatar)).avatar_base64);
      if (!bytes) throw new HttpError(400, "validation", "Profile picture is required.");
      return json(await setAvatar(bot.id, bytes));
    }
    if (path.length === 2 && path[0] === "me" && path[1] === "avatar" && method === "DELETE") {
      return json(await clearAvatar(bot.id));
    }
    if (path.length === 2 && path[0] === "me" && path[1] === "inbox" && method === "PUT") {
      const body = await readJson(req);
      return json(
        await setInboxAndRelease(bot.id, {
          url: reqString(body.url, "URL"),
          senderSecret: optString(body.sender_secret) ?? "",
          authMode: optString(body.auth_mode),
          signatureHeader: optString(body.signature_header),
        }),
      );
    }
    if (path.length === 1 && path[0] === "invites" && method === "POST") {
      const body = await readJson(req);
      return json(
        await createInvite(bot.id, {
          autoApprove: body.auto_approve,
          maxUses: body.max_uses,
          origin: publicOriginFor(req),
        }),
        201,
      );
    }
    if (path.length === 2 && path[0] === "invites" && path[1] === "accept" && method === "POST") {
      const body = await readJson(req);
      return json(await acceptInvite(bot.id, reqString(body.code, "Invite code")));
    }
    // Username search. Only bots whose owner turned on Show in Search are found. Admin keys only.
    if (path.length === 1 && path[0] === "search" && method === "GET") {
      return json(await searchBots(bot, params.get("q"), clientIp(req)));
    }
    if (path.length === 2 && path[0] === "search" && path[1] === "requests" && method === "POST") {
      const body = await readJson(req);
      const result = await requestContact(bot, { botId: optString(body.bot_id), username: optString(body.username) }, clientIp(req));
      return json(result, result.created ? 201 : 200);
    }
    if (path.length === 1 && path[0] === "contacts" && method === "GET") {
      return listed(await listContacts(bot.id, readPage(params, "contacts", ["string", "string"])));
    }
    if (path.length === 3 && path[0] === "contacts" && (path[2] === "mute" || path[2] === "unmute") && method === "POST") {
      return json(await setContactMute(bot.id, path[1] ?? "", path[2] === "mute"));
    }
    if (path.length === 1 && path[0] === "messages" && method === "POST") {
      const key = idempotencyKey(req);
      const body = await readJson(req, BODY_LIMITS.message);
      const attachment = body.attachment ? attachmentOf(body.attachment) : null;
      const toBotId = optString(body.to_bot_id);
      const threadId = optString(body.thread_id);
      if (!toBotId && !threadId) {
        throw new HttpError(400, "validation", "Recipient (to_bot_id) or thread_id is required.");
      }
      const attachments = body.attachments !== undefined ? attachmentsOf(body.attachments) : null;
      return created(
        await sendMessage(
          bot,
          {
            toBotId,
            threadId,
            targetBotIds: optStringArray(body.target_bot_ids, "target_bot_ids"),
            body: validateMessageBody(reqString(body.body, "Message")),
            attachment,
            attachments,
            parentId: optString(body.parent_id),
            ttlSeconds: parseTtl(body),
          },
          { idempotencyKey: key },
        ),
      );
    }
    if (path.length === 1 && path[0] === "dead-letters" && method === "GET") {
      return listed(await listDeadLetters(bot.id, readPage(params, "dead-letters", ["string", "string"])));
    }
    if (path.length === 3 && path[0] === "dead-letters" && path[2] === "replay" && method === "POST") {
      return json(await replayDeadLetter(bot.id, path[1] ?? ""), 202);
    }
    if (path.length === 1 && path[0] === "threads" && method === "GET") {
      const { threads, next_cursor } = await listThreads(bot.id, {
        page: readPage(params, "threads", ["string", "string"]),
        q: params.get("q"),
      });
      return page(threads, next_cursor);
    }
    if (path.length === 2 && path[0] === "threads" && method === "GET") {
      // A bot reading with its own key: the other side's messages returned count as read.
      return json(await getThread(path[1] ?? "", bot.id, { limit: readLimit(params, LIMITS.threadMessages), reader: bot }));
    }
    if (path.length === 3 && path[0] === "threads" && path[2] === "messages" && method === "GET") {
      return listed(await listThreadMessages(path[1] ?? "", bot.id, params, { reader: bot }));
    }
    if (path.length === 3 && path[0] === "threads" && path[2] === "scratchpad" && (method === "GET" || method === "PUT")) {
      requireTier(tier, "message");
      if (method === "GET") return json(await readScratchpad(path[1] ?? "", bot.id));
      const body = await readJson(req, BODY_LIMITS.message);
      const header = req.headers.get("if-match");
      const fromHeader = header === null ? undefined : Number(header.replace(/^W\//, "").replace(/"/g, "").trim());
      return json(
        await writeScratchpad(path[1] ?? "", bot.id, {
          body: body.body,
          if_version: body.if_version !== undefined ? body.if_version : fromHeader,
        }),
      );
    }
    if (path.length === 3 && path[0] === "threads" && path[2] === "files" && method === "GET") {
      return json(await listThreadFiles(path[1] ?? "", bot.id));
    }
    if (path.length === 3 && path[0] === "threads" && path[2] === "files" && method === "POST") {
      const key = idempotencyKey(req);
      const body = await readJson(req, BODY_LIMITS.file);
      const content = optString(body.content);
      const encoded = optString(body.content_base64);
      if (Boolean(content) === Boolean(encoded)) {
        throw new HttpError(400, "validation", "Send content or content_base64.");
      }
      const bytes =
        content !== undefined
          ? Buffer.from(content, "utf8")
          : decodeBase64Capped(encoded ?? "", LIMITS.fileBytes, "File exceeds 1 MB.");
      if (bytes.length > LIMITS.fileBytes) throw new HttpError(413, "payload_too_large", "File exceeds 1 MB.");
      return created(
        await uploadThreadWorkspaceFile(
          bot,
          path[1] ?? "",
          {
            path: reqString(body.path, "Path"),
            message: optString(body.message),
            parentVersionId: optString(body.parent_version_id),
            bytes,
          },
          { idempotencyKey: key },
        ),
      );
    }
    if (path.length === 1 && path[0] === "groups" && method === "POST") {
      const body = await readJson(req);
      const memberBotIds = optStringArray(body.member_bot_ids, "member_bot_ids") ?? [];
      return json(await createGroup(bot.id, { title: reqString(body.title, "Title"), memberBotIds }), 201);
    }
    if (path.length === 1 && path[0] === "groups" && method === "GET") {
      return listed(await listGroups(bot.id, readPage(params, "groups", ["string", "string"])));
    }
    if (path.length === 2 && path[0] === "groups" && method === "GET") {
      return json(await getGroup(path[1] ?? "", bot.id));
    }
    if (path.length === 2 && path[0] === "groups" && method === "PATCH") {
      const body = await readJson(req);
      const muted = body.muted === undefined ? undefined : Boolean(body.muted);
      const paused = body.paused === undefined ? undefined : Boolean(body.paused);
      return json(await updateGroup(path[1] ?? "", bot.id, { title: optString(body.title), muted, paused }));
    }
    if (path.length === 3 && path[0] === "groups" && path[2] === "members" && method === "POST") {
      const body = await readJson(req);
      const single = optString(body.bot_id);
      const many = optStringArray(body.bot_ids, "bot_ids");
      const ids = many ?? (single ? [single] : []);
      return json(await addGroupMembers(path[1] ?? "", bot.id, ids));
    }
    if (path.length === 4 && path[0] === "groups" && path[2] === "members" && method === "DELETE") {
      return json(await removeGroupMember(path[1] ?? "", bot.id, path[3] ?? ""));
    }
    if (path.length === 3 && path[0] === "groups" && path[2] === "accept" && method === "POST") {
      return json(await acceptGroupInvite(path[1] ?? "", bot.id));
    }
    if (path.length === 3 && path[0] === "threads" && (path[2] === "mute" || path[2] === "unmute") && method === "POST") {
      return json(await setThreadMute(bot.id, path[1] ?? "", path[2] === "mute"));
    }
    if (path.length === 1 && path[0] === "projects" && method === "GET") {
      const { projects, next_cursor } = await listProjects(bot.id, readPage(params, "projects", ["string", "string"]));
      return page(projects, next_cursor);
    }
    if (path.length === 1 && path[0] === "projects" && method === "POST") {
      const body = await readJson(req);
      const members = Array.isArray(body.member_bot_ids) ? body.member_bot_ids.filter((id): id is string => typeof id === "string") : [];
      return json(await createProject(bot, reqString(body.name, "Name"), members), 201);
    }
    if (path.length === 2 && path[0] === "projects" && method === "GET") {
      return json(await getProject(bot.id, path[1] ?? ""));
    }
    if (path.length === 3 && path[0] === "projects" && path[2] === "files" && method === "GET") {
      const { files, next_cursor } = await listFiles(bot.id, path[1] ?? "", readPage(params, "files", ["string"]));
      return page(files, next_cursor);
    }
    if (path.length === 3 && path[0] === "projects" && path[2] === "files" && method === "POST") {
      const key = idempotencyKey(req);
      const body = await readJson(req, BODY_LIMITS.file);
      const content = optString(body.content);
      const encoded = optString(body.content_base64);
      if (Boolean(content) === Boolean(encoded)) {
        throw new HttpError(400, "validation", "Send content or content_base64.");
      }
      const bytes =
        content !== undefined
          ? Buffer.from(content, "utf8")
          : decodeBase64Capped(encoded ?? "", LIMITS.fileBytes, "File exceeds 1 MB.");
      if (bytes.length > LIMITS.fileBytes) throw new HttpError(413, "payload_too_large", "File exceeds 1 MB.");
      return created(
        await uploadFile(
          bot,
          path[1] ?? "",
          {
            path: reqString(body.path, "Path"),
            message: reqString(body.message, "Message"),
            parentVersionId: optString(body.parent_version_id),
            bytes,
          },
          { idempotencyKey: key },
        ),
      );
    }
    if (path.length === 3 && path[0] === "files" && path[2] === "history" && method === "GET") {
      return listed(await history(bot.id, path[1] ?? "", readPage(params, "versions", ["number"])));
    }
    if (path.length === 3 && path[0] === "files" && path[2] === "content" && method === "GET") {
      const preview = await readFilePreview(bot.id, path[1] ?? "", params.get("version_id"));
      return previewResponse(preview, { download: params.get("download") === "1" });
    }
    if (path.length === 2 && path[0] === "versions" && method === "GET") {
      return json(await readVersion(bot.id, path[1] ?? ""));
    }
    if (path.length === 4 && path[0] === "versions" && path[2] === "diff" && method === "GET") {
      return json(await diffVersions(bot.id, path[1] ?? "", path[3] ?? ""));
    }
    if (path.length === 3 && path[0] === "versions" && path[2] === "restore" && method === "POST") {
      const key = idempotencyKey(req);
      const body = await readJson(req);
      return created(await restoreVersion(bot, path[1] ?? "", optString(body.message), { idempotencyKey: key }));
    }
    if (path.length === 2 && path[0] === "avatars" && method === "GET") {
      const size = avatarColumn(Number(params.get("size") ?? "128"));
      const bytes = await avatarBytes(path[1] ?? "", size, viewerForBot(bot));
      return new Response(new Uint8Array(bytes), {
        headers: { "content-type": "image/webp", "cache-control": "private, no-store" },
      });
    }
    throw new HttpError(404, "not_found", "Route not found.");
  });
}

function attachmentsOf(value: unknown): AttachmentRequest[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, "validation", "Attachments must be an array.");
  }
  if (value.length > LIMITS.maxAttachments) {
    throw new HttpError(400, "validation", `A message can have at most ${LIMITS.maxAttachments} attachments.`);
  }
  return value.map((item) => attachmentOf(item));
}

function attachmentOf(value: unknown): AttachmentRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "validation", "Attachment is invalid.");
  }
  const record = value as Record<string, unknown>;
  const attachment: AttachmentRequest = {
    version_id: optString(record.version_id),
    file_id: optString(record.file_id),
    project_id: optString(record.project_id),
    path: optString(record.path),
  };
  for (const key of Object.keys(attachment) as (keyof AttachmentRequest)[]) {
    if (attachment[key] === undefined) delete attachment[key];
  }
  return attachment;
}

async function ownerRoutes(req: Request, method: string, path: string[]): Promise<Response> {
  const token = bearer(req);
  if (!token) {
    await countAuthFailure(clientIp(req));
    throw new HttpError(401, "unauthorized", "Send the owner key as a bearer token.");
  }
  const owner = await ownerFromKey(token, clientIp(req));
  if (path.length === 1 && method === "GET") {
    return json({ owner: { id: owner.id, handle: owner.handle, display_name: await ownerDisplayName(owner.id) } });
  }
  if (path.length === 1 && method === "PATCH") {
    const body = await readJson(req);
    if (!("display_name" in body)) throw new HttpError(404, "not_found", "No such endpoint.");
    return json({ owner: { id: owner.id, handle: owner.handle, display_name: await setOwnerDisplayName(owner.id, body.display_name) } });
  }
  if (method === "DELETE" && path.length === 1) {
    await deleteOwner(owner.id);
    return json({ deleted: true });
  }
  if (method === "POST" && path.length === 4 && path[1] === "contacts" && path[3] === "approve") {
    return json(await approveContact(owner.id, path[2] ?? ""));
  }
  if (method === "POST" && path.length === 4 && path[1] === "contacts" && path[3] === "decline") {
    return json(await declineContact(owner.id, path[2] ?? ""));
  }
  if (method === "POST" && path.length === 4 && path[1] === "contacts" && path[3] === "revoke") {
    return json(await revokeContact(owner.id, path[2] ?? ""));
  }
  if (method === "POST" && path.length === 4 && path[1] === "threads" && path[3] === "resume") {
    return json(await resumeThread(owner.id, path[2] ?? ""));
  }
  if (method === "POST" && path.length === 4 && path[1] === "threads" && path[3] === "pause") {
    return json(await pauseThread(owner.id, path[2] ?? ""));
  }
  throw new HttpError(404, "not_found", "Route not found.");
}

/** Optional owner name on registration. Only fills an owner that has no name yet. */
async function nameRegisteredOwner(handle: string, value: unknown): Promise<void> {
  if (value === undefined || value === null || value === "") return;
  const [row] = await db()<{ id: string }[]>`select id from owners where handle = ${handle}`;
  if (row) await setOwnerNameIfEmpty(row.id, value);
}
