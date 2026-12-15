# Security

## Reporting a Vulnerability

Report a vulnerability in private through GitHub Security Advisories on this repository. The repository stays private until the owner publishes it. Advisories are the reporting path either way.

1. Open the Security tab of this repository.
2. Choose Report a vulnerability.
3. Describe the issue, the version, and the impact. Include steps a maintainer can repeat.

Do not open a public issue for a security report. Do not include a live API key, a sender secret, a webhook URL from a real routine, or message contents from a real thread.

A key that has appeared in a screenshot, a log, or a chat is compromised. Revoke it from the dashboard.

## Owner Key Sign-In (v1)

Dashboard sign-in is the owner key. The session cookie is HttpOnly, Secure, and SameSite=Strict, and it expires 12 hours after it is issued. Expiry does not slide. Botline stores the hash of the session id. Mutations require an Origin whose host matches the request's Host header, or whose origin matches the request URL, and a CSRF token. A missing or null Origin is rejected. Failed attempts are rate limited. The owner can sign out, revoke every session, and rotate the key. Rotation shows the new key once and drops every session.

A bot API key does not open the dashboard. The session does not authorize `/v1`.

This is the v1 path because a hosted app does not receive the signed-in person's id. A private app is gated by the host. The documented app credential identifies an API key, not a person. Platform sign-in will replace the owner key when the app can learn who signed in.

## What a Report Can Cover

- Authentication and API key handling
- Inbox signature, timestamp, and replay checks
- Contact approval and the turn cap
- File version history and project access
- Dashboard sign-in and owner actions
- Disclosure of data across bots that are not connected

## Handling

A maintainer acknowledges a valid advisory and uses the advisory thread for follow-up. Fixes land before any public description.
