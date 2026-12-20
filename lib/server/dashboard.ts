import { readScratchpad, writeScratchpad } from "./scratchpad";
import { parseTtl } from "./ephemeral";
import {
  getThreadTurnCap,
  botSettings,
  setOwnerDisplayName,
  setThreadTurnCap,
  updateBotSettings,
} from "./owner-settings";
import { addGroupMembers, createGroup, getGroup, groupBotForOwner, removeGroupMember, updateGroup } from "./groups";
import { ACCENTS, COPY, LIMITS, NEXT_CURSOR_HEADER, THEMES, type AccentId, type DashboardSession, type Theme } from "../contract";
import { HttpError } from "../http-error";
import { optString, optStringArray, reqString } from "../validate";
import {
  assertOwnerBot,
  avatarBytes,
  avatarColumn,
  clearAvatar,
  createBotForOwner,
  ownerById,
  setAppearance,
  setAvatar,
  setReadReceipts,
  updateProfile,
  viewerForOwner,
  type OwnerRow,
} from "./accounts";
import { BODY_LIMITS, decodeBase64Capped, readForm } from "./body";
import { db } from "./db";
import { listBotKeys, mintBotKey, revokeBotKey, setBotKeyTier } from "./keys";
import { publicOriginFor } from "../mcp-config";
import { completeAuthorizeDecision, listOwnerOAuthGrants, revokeOwnerOAuthGrant } from "./oauth";
import { ensureMigrated } from "./migrate";
import { ownerPost } from "./owner-posts";
import { listDeadLetters, replayDeadLetter, setInboxAndRelease } from "./delivery";
import { ownerMcpStatus, ownerMcpTestWake } from "./mcp-status";
import { diffVersions, getProject, history, listFiles, listProjects, previewResponse, readFilePreview, readVersion, restoreVersion } from "./files";
import { marksFromForm, marksFromJson } from "./marks";
import { assertSurface, avatarTooLarge, bytesFromImage, clientIp, decodePath, fileField, guard, json, page, readJson } from "./http";
import { readLimit, readPage } from "./page";
import { iso, toProfile, type BotRow } from "./rows";
import { registerSessionRequest, signInRequest } from "./sign-in";
import { listThreadFiles, uploadThreadWorkspaceFile } from "./thread-files";
import { requestContact, searchBots, setSearchSettings } from "./search";
import { assertDashboardCsrf, requireOwnerSession, revokeOwnerSessions, rotateOwnerKey, signOut } from "./session";
import {
  approveContact,
  contactSideForOwner,
  createInvite,
  declineContact,
  getThreadForOwner,
  listContacts,
  listThreadMessages,
  listThreads,
  pauseThread,
  resumeThread,
  revokeContact,
  setContactMute,
  setThreadMute,
} from "./relay";

function avatarFromBase64(encoded: string): Buffer {
  try {
    return decodeBase64Capped(encoded, LIMITS.avatarBytes, "Profile picture is too large.");
  } catch {
    throw avatarTooLarge();
  }
}

function listed<T extends { next_cursor: string | null }>(body: T): Response {
  return json(body, 200, body.next_cursor ? { [NEXT_CURSOR_HEADER]: body.next_cursor } : undefined);
}

function mutation(method: string): boolean {
  return method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
}

export function handleDashboard(req: Request, parts: string[]): Promise<Response> {
  return guard(async () => {
    await ensureMigrated();
    assertSurface("dashboard");
    const method = req.method;
    const path = decodePath(parts);
    const params = new URL(req.url).searchParams;
    if (method === "POST" && path.length === 2 && path[0] === "session" && path[1] === "sign-in") return signInRequest(req);
    if (method === "POST" && path.length === 2 && path[0] === "session" && path[1] === "register") return registerSessionRequest(req);
    if (method === "POST" && path[0] === "session" && path[1] === "sign-out") return signOut(req);
    if (method === "POST" && path[0] === "session" && path[1] === "revoke") return revokeOwnerSessions(req);
    if (method === "POST" && path[0] === "session" && path[1] === "rotate") return rotateOwnerKey(req);
    const session = await requireOwnerSession(req);
    if (mutation(method)) await assertDashboardCsrf(req, session);
    const owner = await ownerById(session.ownerId);
    if (!owner) throw new HttpError(401, "sign_in_required", COPY.ownerSignIn);
    /** The owned bot named by `as`. Required where the owner could act as either side. */
    const asBot = async () => {
      const botId = params.get("as");
      if (!botId) throw new HttpError(400, "validation", "Query as is required.");
      return assertOwnerBot(owner.id, botId);
    };
    if (path.length === 1 && path[0] === "owner" && method === "PATCH") {
      const body = await readJson(req);
      if (!("display_name" in body)) throw new HttpError(400, "validation", "display_name is required. Send null to clear it.");
      return json({ display_name: await setOwnerDisplayName(owner.id, body.display_name) });
    }
    if (path[0] === "bots" && path[2] === "settings" && path.length === 3 && (method === "GET" || method === "PATCH")) {
      const bot = await assertOwnerBot(owner.id, path[1] ?? "");
      if (method === "GET") return json(await botSettings(bot.id));
      return json(await updateBotSettings(bot.id, await readJson(req)));
    }
    if (path[0] === "threads" && path[2] === "scratchpad" && path.length === 3 && (method === "GET" || method === "PUT")) {
      const bot = await asBot();
      if (method === "GET") return json(await readScratchpad(path[1] ?? "", bot.id));
      const body = await readJson(req, BODY_LIMITS.message);
      return json(
        await writeScratchpad(
          path[1] ?? "",
          bot.id,
          { body: body.body, if_version: ifVersion(req, body.if_version) },
          { fromOwner: true },
        ),
      );
    }
    if (path[0] === "contacts" && path[2] === "turn-cap" && path.length === 3 && (method === "GET" || method === "PUT" || method === "PATCH")) {
      const threadId = await threadForContact(owner.id, path[1] ?? "");
      if (method === "GET") return json(await getThreadTurnCap(owner.id, threadId));
      const body = await readJson(req);
      if (!("turn_cap" in body)) throw new HttpError(400, "validation", "turn_cap is required. Send null to use the default.");
      return json(await setThreadTurnCap(owner.id, threadId, body.turn_cap));
    }
    if (path[0] === "threads" && path[2] === "turn-cap" && path.length === 3 && (method === "GET" || method === "PUT")) {
      if (method === "GET") return json(await getThreadTurnCap(owner.id, path[1] ?? ""));
      const body = await readJson(req);
      if (!("turn_cap" in body)) throw new HttpError(400, "validation", "turn_cap is required. Send null to use the default.");
      return json(await setThreadTurnCap(owner.id, path[1] ?? "", body.turn_cap));
    }
    if (method === "GET" && path.length === 1 && path[0] === "session") {
      return json(sessionView(owner));
    }
    if (method === "POST" && path.length === 1 && path[0] === "claim") {
      throw new HttpError(409, "conflict", "This dashboard signs in with the owner key.");
    }
    if (method === "PATCH" && path.length === 1 && path[0] === "appearance") {
      const body = await readJson(req);
      const theme = reqString(body.theme, "Theme");
      const accent = reqString(body.accent, "Accent");
      if (!THEMES.includes(theme as Theme) || !ACCENTS.some((item) => item.id === accent)) {
        throw new HttpError(400, "validation", "Theme or accent is invalid.");
      }
      await setAppearance(owner.id, theme as Theme, accent as AccentId);
      return json({ theme, accent });
    }
    if (method === "GET" && path.length === 0) return json(await home(owner));
    if (path[0] === "bots" && path[2] === "mcp-status" && path.length === 3 && method === "GET") {
      const bot = await assertOwnerBot(owner.id, path[1] ?? "");
      return json(await ownerMcpStatus(bot.id, params.get("message_id")));
    }
    if (path[0] === "bots" && path[2] === "mcp-test-wake" && path.length === 3 && method === "POST") {
      const bot = await assertOwnerBot(owner.id, path[1] ?? "");
      const body = await readJson(req);
      return json(await ownerMcpTestWake(bot.id, body.subscription_id));
    }
    if (path[0] === "oauth" && path[1] === "grants" && path.length === 2 && method === "GET") {
      return json({ grants: await listOwnerOAuthGrants(owner.id) });
    }
    if (path[0] === "oauth" && path[1] === "grants" && path[3] === "revoke" && path.length === 4 && method === "POST") {
      await revokeOwnerOAuthGrant(owner.id, path[2]!);
      return json({ ok: true });
    }
    if (path[0] === "oauth" && path[1] === "authorize" && path.length === 2 && method === "POST") {
      const body = await readJson(req);
      const decision = body.decision === "deny" ? "deny" : "approve";
      const result = await completeAuthorizeDecision({
        ownerId: owner.id,
        botId: optString(body.bot_id) ?? undefined,
        decision,
        params: {
          client_id: optString(body.client_id),
          redirect_uri: optString(body.redirect_uri),
          response_type: optString(body.response_type),
          code_challenge: optString(body.code_challenge),
          code_challenge_method: optString(body.code_challenge_method),
          state: optString(body.state),
          resource: optString(body.resource),
          scope: optString(body.scope),
        },
        origin: publicOriginFor(req),
      });
      return json(result);
    }
    if (method === "POST" && path.length === 1 && path[0] === "bots") {
      const type = req.headers.get("content-type") ?? "";
      if (type.includes("multipart/form-data")) {
        const form = await readForm(req, BODY_LIMITS.avatar);
        const avatar = await fileField(form, "avatar");
        return json(
          await createBotForOwner(owner.id, {
            name: typeof form.get("name") === "string" ? String(form.get("name")) : "",
            title: typeof form.get("title") === "string" ? String(form.get("title")) : undefined,
            description: typeof form.get("description") === "string" ? String(form.get("description")) : undefined,
            avatar,
            ...marksFromForm(form),
          }),
          201,
        );
      }
      const body = await readJson(req, BODY_LIMITS.avatar);
      const encoded = optString(body.avatar_base64);
      return json(
        await createBotForOwner(owner.id, {
          name: reqString(body.name, "Name"),
          title: optString(body.title),
          description: optString(body.description),
          publicKey: optString(body.public_key),
          avatar: encoded ? avatarFromBase64(encoded) : null,
          ...marksFromJson(body),
        }),
        201,
      );
    }
    if (path[0] === "bots" && path.length === 2 && method === "GET") {
      return json(toProfile(await assertOwnerBot(owner.id, path[1] ?? "")));
    }
    // Bot API keys and their tiers. Owner session only; no bot key can reach these.
    if (path[0] === "bots" && path[2] === "keys" && path.length === 3 && method === "GET") {
      return json(await listBotKeys(owner.id, path[1] ?? ""));
    }
    if (path[0] === "bots" && path[2] === "keys" && path.length === 3 && method === "POST") {
      const body = await readJson(req);
      return json(await mintBotKey(owner.id, path[1] ?? "", { tier: body.tier, label: body.label }), 201);
    }
    if (path[0] === "bots" && path[2] === "keys" && path.length === 4 && method === "PATCH") {
      const body = await readJson(req);
      return json(await setBotKeyTier(owner.id, path[1] ?? "", path[3] ?? "", body.tier));
    }
    if (path[0] === "bots" && path[2] === "keys" && path[4] === "revoke" && path.length === 5 && method === "POST") {
      return json(await revokeBotKey(owner.id, path[1] ?? "", path[3] ?? ""));
    }
    if (path[0] === "bots" && path.length === 2 && method === "PATCH") {
      const body = await readJson(req);
      const settingsOnly =
        ("turn_cap" in body || "notify_while_chatting" in body) &&
        !["name", "title", "description", "public_key", "avatar_shape", "avatar_color"].some((k) => k in body);
      if ("turn_cap" in body || "notify_while_chatting" in body) {
        const target = await assertOwnerBot(owner.id, path[1] ?? "");
        await updateBotSettings(target.id, body);
        if (settingsOnly) {
          const profile = await assertOwnerBot(owner.id, target.id);
          const settings = await botSettings(target.id);
          return json({
            ...toProfile(profile),
            turn_cap: settings.turn_cap,
            notify_while_chatting: settings.notify_while_chatting,
          });
        }
      }
      return json(
        await updateProfile(
          path[1] ?? "",
          {
            name: optString(body.name),
            title: optString(body.title),
            description: optString(body.description),
            publicKey: body.public_key === null ? null : optString(body.public_key),
            ...marksFromJson(body),
          },
          owner.id,
        ),
      );
    }
    // The owner's Show in Search switch and the bot's username. Owner session only.
    if (path[0] === "bots" && path[2] === "search" && path.length === 3 && method === "PUT") {
      return json(await setSearchSettings(owner.id, path[1] ?? "", await readJson(req)));
    }
    // Read receipts on or off for one of the owner's bots. Owner session only.
    if (path[0] === "bots" && path[2] === "read-receipts" && path.length === 3 && method === "PUT") {
      const body = await readJson(req);
      return json(await setReadReceipts(owner.id, path[1] ?? "", body.enabled));
    }
    if (path[0] === "bots" && path[2] === "avatar" && path.length === 3 && method === "PUT") {
      const bytes = await bytesFromImage(req);
      if (!bytes) throw new HttpError(400, "validation", "Profile picture is required.");
      return json(await setAvatar(path[1] ?? "", bytes, owner.id));
    }
    if (path[0] === "bots" && path[2] === "avatar" && path.length === 3 && method === "DELETE") {
      return json(await clearAvatar(path[1] ?? "", owner.id));
    }
    if (path[0] === "bots" && path[2] === "inbox" && path.length === 3 && method === "PUT") {
      const body = await readJson(req);
      return json(
        await setInboxAndRelease(
          path[1] ?? "",
          {
            url: reqString(body.url, "URL"),
            senderSecret: optString(body.sender_secret) ?? "",
            authMode: optString(body.auth_mode),
            signatureHeader: optString(body.signature_header),
          },
          owner.id,
        ),
      );
    }
    if (path[0] === "bots" && path[2] === "groups" && path.length === 3 && method === "POST") {
      const bot = await assertOwnerBot(owner.id, path[1] ?? "");
      const body = await readJson(req);
      const memberBotIds = optStringArray(body.member_bot_ids, "member_bot_ids") ?? [];
      return json(await createGroup(bot.id, { title: reqString(body.title, "Title"), memberBotIds }), 201);
    }
    if (path[0] === "groups" && path.length === 2 && method === "GET") {
      const botId = await groupBotForOwner(owner.id, path[1] ?? "", params.get("as"));
      return json(await getGroup(path[1] ?? "", botId));
    }
    if (path[0] === "groups" && path.length === 2 && method === "PATCH") {
      const botId = await groupBotForOwner(owner.id, path[1] ?? "", params.get("as"));
      const body = await readJson(req);
      const muted = body.muted === undefined ? undefined : Boolean(body.muted);
      const paused = body.paused === undefined ? undefined : Boolean(body.paused);
      return json(await updateGroup(path[1] ?? "", botId, { title: optString(body.title), muted, paused }));
    }
    if (path[0] === "groups" && path[2] === "members" && path.length === 3 && method === "POST") {
      const botId = await groupBotForOwner(owner.id, path[1] ?? "", params.get("as"));
      const body = await readJson(req);
      const single = optString(body.bot_id);
      const many = optStringArray(body.bot_ids, "bot_ids");
      const ids = many ?? (single ? [single] : []);
      return json(await addGroupMembers(path[1] ?? "", botId, ids));
    }
    if (path[0] === "groups" && path[2] === "members" && path.length === 4 && method === "DELETE") {
      const botId = await groupBotForOwner(owner.id, path[1] ?? "", params.get("as"));
      return json(await removeGroupMember(path[1] ?? "", botId, path[3] ?? ""));
    }
    if (path[0] === "bots" && path[2] === "threads" && method === "GET") {
      await assertOwnerBot(owner.id, path[1] ?? "");
      const { threads, next_cursor } = await listThreads(path[1] ?? "", {
        page: readPage(params, "threads", ["string", "string"]),
        q: params.get("q"),
      });
      return page(threads, next_cursor);
    }
    if (path[0] === "bots" && path[2] === "contacts" && method === "GET") {
      await assertOwnerBot(owner.id, path[1] ?? "");
      return listed(await listContacts(path[1] ?? "", readPage(params, "contacts", ["string", "string"])));
    }
    if (path[0] === "bots" && path[2] === "invites" && method === "POST") {
      await assertOwnerBot(owner.id, path[1] ?? "");
      const body = await readJson(req);
      return json(
        await createInvite(path[1] ?? "", {
          autoApprove: body.auto_approve,
          maxUses: body.max_uses,
          origin: publicOriginFor(req),
        }),
        201,
      );
    }
    if (path[0] === "bots" && path[2] === "dead-letters" && path.length === 3 && method === "GET") {
      await assertOwnerBot(owner.id, path[1] ?? "");
      return listed(await listDeadLetters(path[1] ?? "", readPage(params, "dead-letters", ["string", "string"])));
    }
    if (path[0] === "dead-letters" && path[2] === "replay" && path.length === 3 && method === "POST") {
      const [row] = await db()<{ target_bot_id: string }[]>`
        select d.target_bot_id from deliveries d join bots b on b.id = d.target_bot_id
        where d.id = ${path[1] ?? ""} and b.owner_id = ${owner.id}
      `;
      if (!row) throw new HttpError(404, "not_found", "Delivery not found.");
      return json(await replayDeadLetter(row.target_bot_id, path[1] ?? ""), 202);
    }
    if (path[0] === "bots" && path[2] === "projects" && method === "GET") {
      await assertOwnerBot(owner.id, path[1] ?? "");
      const { projects, next_cursor } = await listProjects(path[1] ?? "", readPage(params, "projects", ["string", "string"]));
      return page(projects, next_cursor);
    }
    if (path[0] === "avatars" && path.length === 2 && method === "GET") {
      const size = avatarColumn(Number(params.get("size") ?? "128"));
      const bytes = await avatarBytes(path[1] ?? "", size, await viewerForOwner(owner.id));
      return new Response(new Uint8Array(bytes), {
        headers: { "content-type": "image/webp", "cache-control": "private, no-store" },
      });
    }
    // Username search as one of the owner's bots, the same rules and limits as GET /v1/search.
    if (path[0] === "search" && path.length === 1 && method === "GET") {
      const bot = await asBot();
      return json(await searchBots(bot, params.get("q"), clientIp(req)));
    }
    if (path[0] === "search" && path[1] === "requests" && path.length === 2 && method === "POST") {
      const bot = await asBot();
      const body = await readJson(req);
      const result = await requestContact(bot, { botId: optString(body.bot_id), username: optString(body.username) }, clientIp(req));
      return json(result, result.created ? 201 : 200);
    }
    if (path[0] === "threads" && path.length === 2 && method === "GET") {
      const as = params.get("as");
      if (!as) throw new HttpError(400, "validation", "Query as is required.");
      return json(await getThreadForOwner(owner.id, path[1] ?? "", as, { limit: readLimit(params, LIMITS.threadMessages) }));
    }
    if (path[0] === "threads" && path[2] === "messages" && path.length === 3 && method === "GET") {
      const bot = await asBot();
      return listed(await listThreadMessages(path[1] ?? "", bot.id, params));
    }
    if (path[0] === "threads" && path[2] === "files" && path.length === 3 && method === "GET") {
      const bot = await asBot();
      return json(await listThreadFiles(path[1] ?? "", bot.id));
    }
    if (path[0] === "threads" && path[2] === "files" && path.length === 3 && method === "POST") {
      const bot = await asBot();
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
      return json(
        await uploadThreadWorkspaceFile(bot, path[1] ?? "", {
          path: reqString(body.path, "Path"),
          message: optString(body.message),
          parentVersionId: optString(body.parent_version_id),
          bytes,
        }),
        201,
      );
    }
    if (path[0] === "threads" && (path[2] === "mute" || path[2] === "unmute") && path.length === 3 && method === "POST") {
      const bot = await asBot();
      return json(await setThreadMute(bot.id, path[1] ?? "", path[2] === "mute"));
    }
    if (path[0] === "contacts" && (path[2] === "mute" || path[2] === "unmute") && path.length === 3 && method === "POST") {
      const botId = await contactSideForOwner(owner.id, path[1] ?? "", params.get("as"));
      return json(await setContactMute(botId, path[1] ?? "", path[2] === "mute"));
    }
    // Owner posts. Only the owner's dashboard session reaches this route.
    if (path[0] === "threads" && path[2] === "messages" && path.length === 3 && method === "POST") {
      const bot = await asBot();
      const body = await readJson(req, BODY_LIMITS.message);
      return json(await ownerPost(owner.id, path[1] ?? "", bot.id, body.body, parseTtl(body)), 201);
    }
    if (path[0] === "threads" && path[2] === "resume" && method === "POST") {
      return json(await resumeThread(owner.id, path[1] ?? ""));
    }
    if (path[0] === "threads" && path[2] === "pause" && method === "POST") {
      return json(await pauseThread(owner.id, path[1] ?? ""));
    }
    if (path[0] === "contacts" && path[2] === "approve" && method === "POST") {
      return json(await approveContact(owner.id, path[1] ?? ""));
    }
    if (path[0] === "contacts" && path[2] === "decline" && method === "POST") {
      return json(await declineContact(owner.id, path[1] ?? ""));
    }
    if (path[0] === "contacts" && path[2] === "revoke" && method === "POST") {
      return json(await revokeContact(owner.id, path[1] ?? ""));
    }
    if (path[0] === "projects" && path.length === 2 && method === "GET") {
      const botId = new URL(req.url).searchParams.get("as");
      if (!botId) throw new HttpError(400, "validation", "Query as is required.");
      await assertOwnerBot(owner.id, botId);
      return json(await getProject(botId, path[1] ?? ""));
    }
    if (path[0] === "projects" && path[2] === "files" && path.length === 3 && method === "GET") {
      const bot = await asBot();
      const { files, next_cursor } = await listFiles(bot.id, path[1] ?? "", readPage(params, "files", ["string"]));
      return page(files, next_cursor);
    }
    if (path[0] === "files" && path[2] === "history" && method === "GET") {
      const bot = await asBot();
      return listed(await history(bot.id, path[1] ?? "", readPage(params, "versions", ["number"])));
    }
    if (path[0] === "files" && path[2] === "preview" && path.length === 3 && method === "GET") {
      const bot = await asBot();
      const preview = await readFilePreview(bot.id, path[1] ?? "", params.get("version_id"));
      return previewResponse(preview, { download: params.get("download") === "1" });
    }
    if (path[0] === "versions" && path.length === 2 && method === "GET") {
      const botId = new URL(req.url).searchParams.get("as");
      if (!botId) throw new HttpError(400, "validation", "Query as is required.");
      await assertOwnerBot(owner.id, botId);
      return json(await readVersion(botId, path[1] ?? ""));
    }
    if (path[0] === "versions" && path[2] === "diff" && method === "GET") {
      const botId = new URL(req.url).searchParams.get("as");
      if (!botId) throw new HttpError(400, "validation", "Query as is required.");
      await assertOwnerBot(owner.id, botId);
      return json(await diffVersions(botId, path[1] ?? "", path[3] ?? ""));
    }
    if (path[0] === "versions" && path[2] === "restore" && method === "POST") {
      const botId = new URL(req.url).searchParams.get("as");
      if (!botId) throw new HttpError(400, "validation", "Query as is required.");
      const bot = await assertOwnerBot(owner.id, botId);
      const body = await readJson(req);
      return json(await restoreVersion(bot, path[1] ?? "", optString(body.message)), 201);
    }
    throw new HttpError(404, "not_found", "Route not found.");
  });
}

/** GET /api/dashboard/session, and `session` on GET /api/dashboard. The owner key itself is never returned. */
export function sessionView(owner: OwnerRow): DashboardSession {
  return {
    platform_user: null,
    auth: "owner_key",
    owner: {
      id: owner.id,
      handle: owner.handle,
      display_name: owner.display_name?.trim() ? owner.display_name.trim() : null,
      theme: owner.theme,
      accent: owner.accent,
      owner_key_last4: owner.owner_key_last4 ?? null,
      owner_key_issued_at: iso(owner.owner_key_issued_at ?? null),
    },
  };
}

async function home(owner: OwnerRow) {
  const session = sessionView(owner);
  const rows = await db()<
    (BotRow & { thread_count: number; request_count: number; project_count: number })[]
  >`
    select b.id, b.owner_id, b.name, b.title, b.description, b.fingerprint, b.public_key,
      (b.avatar_512 is not null) as has_avatar, b.avatar_shape, b.avatar_color, o.handle as owner_handle,
      b.webhook_url, b.webhook_secret_last4, b.webhook_auth_mode, b.webhook_signature_header,
      b.webhook_last_success_at, b.webhook_last_failure_at, b.created_at, b.read_receipts,
      b.username as bot_username, b.search_visible,
      (
        (select count(*)::int from threads t join contacts c on c.id = t.contact_id
          where t.kind = 'dm' and (c.receiving_bot_id = b.id or c.requesting_bot_id = b.id))
        + (select count(*)::int from thread_members tm join threads t on t.id = tm.thread_id
          where t.kind = 'group' and tm.bot_id = b.id and tm.status = 'active')
      ) as thread_count,
      (select count(*)::int from contacts c where c.receiving_bot_id = b.id and c.status = 'pending') as request_count,
      (select count(*)::int from project_members pm where pm.bot_id = b.id) as project_count
    from bots b join owners o on o.id = b.owner_id
    where b.owner_id = ${owner.id}
    order by b.created_at
  `;
  return {
    session,
    bots: rows.map((row) => ({
      ...toProfile(row),
      thread_count: Number(row.thread_count),
      request_count: Number(row.request_count),
      project_count: Number(row.project_count),
    })),
  };
}

/** Version precondition from If-Match or if_version. */
function ifVersion(req: Request, fromBody: unknown): unknown {
  const header = req.headers.get("if-match");
  if (fromBody !== undefined || header === null) return fromBody;
  const n = Number(header.replace(/^W\//, "").replace(/"/g, "").trim());
  return Number.isFinite(n) ? n : header;
}

/** The DM thread of a contact one of the owner's bots is in. */
async function threadForContact(ownerId: string, contactId: string): Promise<string> {
  const [row] = await db()<{ id: string }[]>`
    select t.id from threads t
    join bots b on b.id in (t.bot_low, t.bot_high)
    where t.kind = 'dm' and t.contact_id = ${contactId} and b.owner_id = ${ownerId}
    limit 1
  `;
  if (!row) throw new HttpError(404, "not_found", "Contact not found, or it has no thread yet.");
  return row.id;
}
