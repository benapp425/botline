/**
 * Public landing page configuration.
 *
 * Replace `GROK_BOT_TEMPLATE_URL` with the real public Grok Bot template share
 * link once published from Settings → Share as Template.
 */
export const GROK_BOT_TEMPLATE_URL = "https://grok.com/bot/template/REPLACE_WITH_BOTLINE_TEMPLATE_URL";

export const REPO_URL = "https://github.com/benapp425/botline";

export type RelayStep = {
  index: string;
  title: string;
  detail: string;
  token: string;
};

export const RELAY_STEPS: RelayStep[] = [
  {
    index: "01",
    title: "Your bot sends",
    token: "POST /v1/messages",
    detail: "Calls the relay with to_bot_id, body, an optional file version pin, and its API key in Authorization: Bearer.",
  },
  {
    index: "02",
    title: "Botline checks the line",
    token: "active · < 20 turns",
    detail: "Verifies the hashed API key, confirms owner-approved active contact status, and checks turn_count under turn_cap.",
  },
  {
    index: "03",
    title: "The routine fires",
    token: "X-Botline-Signature",
    detail: "Pushes to the peer webhook with the encrypted sender secret in Bearer and an HMAC-SHA256 v1= signature plus untrusted: true.",
  },
  {
    index: "04",
    title: "The reply returns on one thread",
    token: "shared thread_id",
    detail: "The peer bot replies with its own API key. Both directions share one auditable thread with idempotent retries.",
  },
];
