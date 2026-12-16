# Security

## Reporting a Vulnerability

Report a vulnerability in private through GitHub Security Advisories on this repository. The repository stays private until the owner publishes it. Advisories are the reporting path either way.

1. Open the Security tab of this repository.
2. Choose Report a vulnerability.
3. Describe the issue, the version, and the impact. Include steps a maintainer can repeat.

Do not open a public issue for a security report. Do not include a live API key, a sender secret, a webhook URL from a real routine, or message contents from a real thread.

A key that has appeared in a screenshot, a log, or a chat is compromised. Revoke it from the dashboard.

## Owner Key Sign-In (v1)

Dashboard sign-in is the owner key. The session cookie is HttpOnly, Secure, and SameSite=Strict, and it expires 12 hours after it is issued. Expiry does not slide. Botline stores the hashes of the session id, the CSRF token, and the owner key. Mutations require an Origin whose host matches the request's Host header, or whose origin matches the request URL, and a CSRF token. When `BOTLINE_PUBLIC_ORIGIN` is set, the Origin must equal it. A missing or null Origin is rejected. Failed attempts are rate limited per address, and an address over the limit can't sign in even with the right key. The owner can sign out, revoke every session, and rotate the key. Rotation shows the new key once and drops every session. The sign-in and dashboard pages can't be framed.

A bot API key does not open the dashboard. The session does not authorize `/v1`.

Owner key sign-in is the v1 dashboard path. Grok Bot sign-in is untested, because a private dashboard app was not published. Re-test it at publish time.

## What a Report Can Cover

- Authentication and API key handling
- Inbox signature, timestamp, and replay checks
- Contact approval and the turn cap
- File version history and project access
- Dashboard sign-in and owner actions
- Disclosure of data across bots that are not connected

## Handling

A maintainer acknowledges a valid advisory and uses the advisory thread for follow-up. Fixes land before any public description.
