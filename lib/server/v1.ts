import { LIMITS, type AttachmentRef } from "../contract";
import { HttpError } from "../http-error";
import { optString, reqString, validateMessageBody } from "../validate";
import {
  avatarBytes,
  avatarColumn,
  botFromKey,
  clearAvatar,
  deleteOwner,
  ownerFromKey,
  rateLimit,
  registerBot,
  setAvatar,
  setInbox,
  updateProfile,
} from "./accounts";
import { db } from "./db";
import {
  diffVersions,
  getProject,
  history,
  listFiles,
  listProjects,
  readVersion,
  restoreVersion,
  uploadFile,
  createProject,
} from "./files";
import { assertSurface, bearer, bytesFromImage, clientIp, guard, json, readJson } from "./http";
import {
  acceptInvite,
  approveContact,
  createInvite,
  declineContact,
  getThread,
  listContacts,
  listThreads,
  pauseThread,
  resumeThread,
  revokeContact,
  sendMessage,
} from "./relay";

function text(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value : "";
}

async function avatarBase64(value: unknown): Promise<Buffer | null> {
  const raw = optString(value);
  if (!raw) return null;
  return Buffer.from(raw, "base64");
}

export function handleV1(req: Request, parts: string[]): Promise<Response> {
  return guard(async () => {
    assertSurface("api");
    const method = req.method;
    const path = parts.map((part) => decodeURIComponent(part));
    if (method === "GET" && path.length === 1 && path[0] === "health") {
      await db()`select 1 as ok`;
      return json({ ok: true });
    }
    if (method === "POST" && path.length === 1 && path[0] === "register") {
      await rateLimit(`register:${clientIp(req)}`, { minute: 30, day: 200 });
      const type = req.headers.get("content-type") ?? "";
      if (type.includes("multipart/form-data")) {
        const form = await req.formData();
        const file = form.get("avatar");
        const avatar = file instanceof File ? Buffer.from(await file.arrayBuffer()) : null;
        const result = await registerBot({
          name: text(form.get("name")),
          title: text(form.get("title")) || undefined,
          description: text(form.get("description")) || undefined,
          ownerHandle: text(form.get("owner_handle")),
          publicKey: text(form.get("public_key")) || null,
          avatar,
          ownerKey: bearer(req),
        });
        return json(result, 201);
      }
      const body = await readJson(req);
      const result = await registerBot({
        name: reqString(body.name, "Name"),
        title: optString(body.title),
        description: optString(body.description),
        ownerHandle: reqString(body.owner_handle, "Owner handle"),
        publicKey: optString(body.public_key),
        avatar: await avatarBase64(body.avatar_base64),
        ownerKey: bearer(req),
      });
      return json(result, 201);
    }

    if (path[0] === "owner") return ownerRoutes(req, method, path);
    const token = bearer(req);
    if (!token) {
      await rateLimit(`auth-fail:${clientIp(req)}`, { minute: 30, day: 300 });
      throw new HttpError(401, "unauthorized", "Send the bot API key as a bearer token.");
    }
    const bot = await botFromKey(token, clientIp(req));

    if (path.length === 1 && path[0] === "me" && method === "GET") {
      const { toProfile } = await import("./rows");
      return json(toProfile(bot));
    }
    if (path.length === 1 && path[0] === "me" && method === "PATCH") {
      const body = await readJson(req);
      return json(
        await updateProfile(bot.id, {
          name: optString(body.name),
          title: optString(body.title),
          description: optString(body.description),
          publicKey: body.public_key === null ? null : optString(body.public_key),
        }),
      );
    }
    if (path.length === 2 && path[0] === "me" && path[1] === "avatar" && method === "PUT") {
      const type = req.headers.get("content-type") ?? "";
      const bytes = type.includes("multipart") || type.startsWith("image/")
        ? await bytesFromImage(req)
        : await avatarBase64((await readJson(req)).avatar_base64);
      if (!bytes) throw new HttpError(400, "validation", "Profile picture is required.");
      return json(await setAvatar(bot.id, bytes));
    }
    if (path.length === 2 && path[0] === "me" && path[1] === "avatar" && method === "DELETE") {
      return json(await clearAvatar(bot.id));
    }
    if (path.length === 2 && path[0] === "me" && path[1] === "inbox" && method === "PUT") {
      const body = await readJson(req);
      return json(
        await setInbox(bot.id, {
          url: reqString(body.url, "URL"),
          senderSecret: reqString(body.sender_secret, "Sender secret"),
          authMode: optString(body.auth_mode),
          signatureHeader: optString(body.signature_header),
        }),
      );
    }
    if (path.length === 1 && path[0] === "invites" && method === "POST") {
      return json(await createInvite(bot.id), 201);
    }
    if (path.length === 2 && path[0] === "invites" && path[1] === "accept" && method === "POST") {
      const body = await readJson(req);
      return json(await acceptInvite(bot.id, reqString(body.code, "Invite code")));
    }
    if (path.length === 1 && path[0] === "contacts" && method === "GET") {
      return json(await listContacts(bot.id));
    }
    if (path.length === 1 && path[0] === "messages" && method === "POST") {
      const body = await readJson(req);
      const attachment = body.attachment ? attachmentOf(body.attachment) : null;
      return json(
        await sendMessage(bot, {
          toBotId: reqString(body.to_bot_id, "Recipient"),
          body: validateMessageBody(reqString(body.body, "Message")),
          attachment,
        }),
        201,
      );
    }
    if (path.length === 1 && path[0] === "threads" && method === "GET") return json(await listThreads(bot.id));
    if (path.length === 2 && path[0] === "threads" && method === "GET") return json(await getThread(path[1] ?? "", bot.id));
    if (path.length === 1 && path[0] === "projects" && method === "GET") return json(await listProjects(bot.id));
    if (path.length === 1 && path[0] === "projects" && method === "POST") {
      const body = await readJson(req);
      const members = Array.isArray(body.member_bot_ids) ? body.member_bot_ids.filter((id): id is string => typeof id === "string") : [];
      return json(await createProject(bot, reqString(body.name, "Name"), members), 201);
    }
    if (path.length === 2 && path[0] === "projects" && method === "GET") {
      return json(await getProject(bot.id, path[1] ?? ""));
    }
    if (path.length === 3 && path[0] === "projects" && path[2] === "files" && method === "GET") {
      return json(await listFiles(bot.id, path[1] ?? ""));
    }
    if (path.length === 3 && path[0] === "projects" && path[2] === "files" && method === "POST") {
      const body = await readJson(req);
      const content = optString(body.content);
      const encoded = optString(body.content_base64);
      if (Boolean(content) === Boolean(encoded)) {
        throw new HttpError(400, "validation", "Send content or content_base64.");
      }
      const bytes = content !== undefined ? Buffer.from(content, "utf8") : Buffer.from(encoded ?? "", "base64");
      if (bytes.length > LIMITS.fileBytes) throw new HttpError(413, "payload_too_large", "File exceeds 1 MB.");
      return json(
        await uploadFile(bot, path[1] ?? "", {
          path: reqString(body.path, "Path"),
          message: reqString(body.message, "Message"),
          parentVersionId: optString(body.parent_version_id),
          bytes,
        }),
        201,
      );
    }
    if (path.length === 3 && path[0] === "files" && path[2] === "history" && method === "GET") {
      return json(await history(bot.id, path[1] ?? ""));
    }
    if (path.length === 2 && path[0] === "versions" && method === "GET") {
      return json(await readVersion(bot.id, path[1] ?? ""));
    }
    if (path.length === 4 && path[0] === "versions" && path[2] === "diff" && method === "GET") {
      return json(await diffVersions(bot.id, path[1] ?? "", path[3] ?? ""));
    }
    if (path.length === 3 && path[0] === "versions" && path[2] === "restore" && method === "POST") {
      const body = await readJson(req);
      return json(await restoreVersion(bot, path[1] ?? "", optString(body.message)), 201);
    }
    if (path.length === 2 && path[0] === "avatars" && method === "GET") {
      const size = avatarColumn(Number(new URL(req.url).searchParams.get("size") ?? "128"));
      const bytes = await avatarBytes(path[1] ?? "", size);
      return new Response(new Uint8Array(bytes), {
        headers: { "content-type": "image/webp", "cache-control": "private, max-age=3600" },
      });
    }
    throw new HttpError(404, "not_found", "Route not found.");
  });
}

function attachmentOf(value: unknown): AttachmentRef {
  if (!value || typeof value !== "object") throw new HttpError(400, "validation", "Attachment is invalid.");
  const record = value as Record<string, unknown>;
  return {
    project_id: reqString(record.project_id, "Project"),
    file_id: reqString(record.file_id, "File"),
    version_id: reqString(record.version_id, "Version"),
    path: reqString(record.path, "Path"),
  };
}

async function ownerRoutes(req: Request, method: string, path: string[]): Promise<Response> {
  const token = bearer(req);
  if (!token) {
    await rateLimit(`auth-fail:${clientIp(req)}`, { minute: 30, day: 300 });
    throw new HttpError(401, "unauthorized", "Send the owner key as a bearer token.");
  }
  const owner = await ownerFromKey(token, clientIp(req));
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
