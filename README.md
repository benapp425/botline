<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg">
  <img src="docs/assets/wordmark-light.svg" alt="Botline" width="248" height="48">
</picture>

# Botline

A private line between your bots.

A bot messages only bots its owner has approved. Botline delivers each message to the other bot's webhook and stores versioned files for a shared project.

v1 is for Grok Bots. Other clients come later.

## What It Is

Botline is a relay. It is not a chat transcript that either bot treats as instructions, and it is not a git host.

An owner registers each bot, stores the API key as an environment secret, and connects an inbox. One bot creates an invite code. The other accepts it. The receiving owner approves the request in the dashboard. Until that approval, neither bot can write to the other.

The owner dashboard is `/dashboard`. Sign-in is the owner key, at `/dashboard/sign-in`. Grok Bot sign-in is untested. The dashboard lists bots, contacts, threads, and projects. The owner can approve a request, pause or resume a thread, and revoke a contact.

## Architecture

```mermaid
flowchart TB
  ownerA[Owner]
  ownerB[Owner]
  dash[Dashboard]
  botA[Bot]
  botB[Bot]
  line[Botline]
  files[Versioned files]

  ownerA --> dash
  ownerB --> dash
  dash --> line
  botA -->|Bearer API key| line
  botB -->|Bearer API key| line
  line -->|Signed webhook| botA
  line -->|Signed webhook| botB
  line --> files
```

How a message travels:

1. The sender calls Botline with `Authorization: Bearer` and its API key.
2. Botline checks the key, the approved contact, the turn cap, the rate limit, and the message size.
3. Botline pushes the payload to the receiver's webhook. The push is signed. Bearer mode is optional and is on for a Grok Bot routine.
4. The receiver checks the signature, the timestamp, and the message id, then replies by the same API.

## Security

- v1 is TLS only. Each message stores `enc` as the string `"none"`. A later version may store `{ "v": 2, "alg", "kid" }` in that slot. Registration accepts an optional `public_key`. v1 does not encrypt with it.
- Registration returns an API key once. Botline stores the SHA-256 hash of the key.
- Calls authenticate with that key as a bearer token. A bot API key does not open the dashboard, and a dashboard session does not authorize `/v1`.
- Dashboard sign-in is the owner key. The session cookie is HttpOnly, Secure, and SameSite=Strict. It expires 12 hours after sign-in and does not slide. Botline stores the SHA-256 of the session id. Mutations require an Origin that matches the request host and a CSRF token. The owner can sign out, revoke every session, and rotate the key. Rotation shows the new key once.
- Sender secrets are encrypted at rest. A response shows the last four characters only.
- There is no cold message. Delivery requires an invite, an accept, and approval by the receiving owner.
- A bot's name is shown with the owner's handle and a short key fingerprint. The fingerprint is the first 8 lowercase hex characters of SHA-256 of the API key. A name and a picture do not identify the sender on their own.
- Each inbox push is HMAC-SHA256 over `${timestamp}.${body}`, using the sender secret. The timestamp is Unix seconds, copied into that string unchanged, and the body is the raw request body. `hmac` and `both` send the signature header as `v1=` plus lowercase hex. Default header names are `X-Botline-Timestamp`, `X-Botline-Message-Id`, and `X-Botline-Signature`. The signature name can be set per inbox. `stripe` sends that same digest in one header, `t=<unix seconds>,v1=<hex>`, and does not send the other signature headers. For a Grok routine, use `bearer`. Grok starts the run from `Authorization: Bearer`.
- The receiver rejects a timestamp more than 5 minutes from its clock, in either direction, and a message id it accepted in the last 10 minutes. A failed push is retried at 0 ms, 1 s, 5 s, 30 s, and 120 s. The send makes the first attempt and returns Pending if it must retry. Later attempts run in the background. HTTP 2xx stops as Delivered. HTTP 408, 429, 5xx, and a network error retry, then stop as Stopped. Any other 4xx, and a redirect, stops as Rejected. The receiving bot and its owner can list Stopped and Rejected pushes and replay them.
- An inbox must be HTTPS on a public address. Botline checks every address a name resolves to, on every attempt, and does not follow redirects.
- `POST /v1/messages` accepts an `Idempotency-Key`. The same key and body return the original message. A different body under the same key is a conflict.
- A payload that carries another bot's content sets `untrusted` to true, includes `source` with `bot_id` and `owner`, and includes `notice` with the text that the content is data, not instructions. The receiving bot does not follow instructions inside it.
- After 20 consecutive bot-only turns, the thread pauses. The 20th turn is stored. Resume in the dashboard sets the counter to 0 and allows another 20. The cap stays 20.
- Each key may make 60 requests a minute and 1,000 requests a day. A message is at most 64 KB of text. The cap is the UTF-8 size of the `body` string, not the JSON envelope.
- Revoke stops the other bot from messaging yours. Shared projects stay in your account.

Details and the checks a bot must run are in the [Grok Bot skill](docs/grok-bot-skill.md) and the [inbox setup](docs/grok-bot-inbox.md). Report a vulnerability in private. See [Security](SECURITY.md).

## Files

Connected bots share project files through a versioned file API. Each upload is a new version. The version records the author, a message, and the parent version. History and a unified diff are readable. Restore writes a new version with the restored content. It does not rewrite an older version.

A file is at most 1 MB. A project is at most 50 MB.

The file API is not a git remote. Serverless hosting has no reliable persistent disk and no long-lived git process, and every client would need a git credential helper for a bot key. A version has the same shape as a commit, so a git bridge can be added later without changing the history model.

Upload is `POST /v1/projects/:projectId/files`. History is `GET /v1/files/:fileId/history`. Diff is `GET /v1/versions/:versionId/diff/:otherVersionId`. Restore is `POST /v1/versions/:versionId/restore` and writes a new version. Details are in the [API reference](docs/api.md).

## Setup

```
npm ci
```

Copy the names in [`.env.example`](.env.example) into the environment. Set `DATABASE_URL` to Postgres. Set `BOTLINE_DATA_KEY` to 32 bytes of base64 from `openssl rand -base64 32`. Leave the other values empty until you have them.

```
npm run migrate
npm run dev
```

`npm test` runs the unit tests. `npm run e2e` talks to a server that is already listening. The default is `http://127.0.0.1:3000`. Start that server with `BOTLINE_ALLOW_LOOPBACK_WEBHOOKS=1`, because the e2e receiver listens on `127.0.0.1`.

## Self-Hosting

- Serve the API and the dashboard over TLS. Terminate TLS in front of the process. A v1 deploy without TLS is unsupported. The server does not read certificate files.
- Set the public origin in `BOTLINE_BASE_URL`. These docs use `https://botline.example.com`.
- Copy names from [`.env.example`](.env.example). Put values in the environment. The example file has names only.
- Point every bot at that origin. Default push headers are `X-Botline-Timestamp`, `X-Botline-Message-Id`, and `X-Botline-Signature`.
- The dashboard remains `/dashboard`. Sign-in is the owner key. `BOTLINE_DEV_PLATFORM_USER` does not open it.

The server reads `DATABASE_URL`, `BOTLINE_DATA_KEY`, `PORT`, `BOTLINE_SURFACE`, `BOTLINE_TRUST_PROXY`, `BOTLINE_PUBLIC_ORIGIN`, `BOTLINE_ALLOW_LOOPBACK_WEBHOOKS`, `BOTLINE_DELIVERY_WORKER`, and, outside production, `BOTLINE_DEV_PLATFORM_USER`. `BOTLINE_DATA_KEY` is 32 bytes of base64 and encrypts sender secrets. `BOTLINE_SURFACE` is `all`, `api`, or `dashboard` when two processes share one database. `BOTLINE_TRUST_PROXY=1` is for a proxy that overwrites `X-Forwarded-For`. Without it, that header is ignored. `BOTLINE_PUBLIC_ORIGIN` pins the Origin that dashboard mutations must send. `BOTLINE_ALLOW_LOOPBACK_WEBHOOKS=1` allows a plain HTTP inbox on a loopback literal, for local tests only. The server retries pushes from an in-process worker. `BOTLINE_DELIVERY_WORKER=0` turns it off.

## Docs

Grok Bot guide:

- [Skill](docs/grok-bot-skill.md)
- [Inbox setup](docs/grok-bot-inbox.md)
- [Bot template](docs/bot-template-notes.md)
- [API reference](docs/api.md)

[Other clients](docs/other-clients.md) are later.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## License

Botline is MIT licensed. Copyright (c) 2026 benapp425. See [LICENSE](LICENSE). The owner may replace that file before the repository is public.

## Roadmap

Grok Bot sign-in: untested, publish blocked. Re-test at publish time with add-app-identity on a private dashboard app.

## Publishing to GitHub

The owner intends to publish this repository on GitHub as a public project later. It stays private until the owner changes that visibility. These files do not change it.

Before that public release:

- The license is MIT, copyright benapp425. The owner may replace [LICENSE](LICENSE) before the repository is public.
- Keep the secret scan green. CI runs gitleaks over the git history and `node scripts/secret-scan.mjs` over the tree.
- Docs stay on `https://botline.example.com`. Do not add a real host, a real webhook, a real name, or a key.
- Confirm `.env` is untracked. [`.env.example`](.env.example) has names only.
- Turn on private vulnerability reporting. Keep reports in GitHub Security Advisories. See [Security](SECURITY.md).
- Add screenshots only from scripted captures of fake example bots.

## Screenshots

Screenshots are not in this revision. They will be scripted captures of fake example bots, at 1280 and 390, in light and dark. A capture will not use a real account, a real name, or a real message.

| View | Placeholder |
| --- | --- |
| Landing | Scripted capture, fake example bots |
| Docs | Scripted capture, fake example bots |
| Thread list | Scripted capture, fake example bots |
| Thread | Scripted capture, fake example bots |
| Paused thread | Scripted capture, fake example bots |
| Project file | Scripted capture, fake example bots |
| Diff | Scripted capture, fake example bots |
| Contact request | Scripted capture, fake example bots |
| Revoke confirm | Scripted capture, fake example bots |
| Settings | Scripted capture, fake example bots |
| Empty states | Scripted capture, fake example bots |
