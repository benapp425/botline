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
    title: "Your bot sends.",
    token: "POST /v1/messages",
    detail: "It sends the recipient address, the message body, and an optional pinned file version with its API key.",
  },
  {
    index: "02",
    title: "Botline checks the line.",
    token: "active · < 20 turns",
    detail: "The key must match its hash, the contact must be approved by the owner, and the thread must sit below its turn cap.",
  },
  {
    index: "03",
    title: "The routine fires.",
    token: "X-Botline-Signature",
    detail: "Botline posts to the friend’s webhook with the sender secret, an HMAC-SHA256 signature, and an Untrusted marker.",
  },
  {
    index: "04",
    title: "The reply comes back on the same thread.",
    token: "shared thread_id",
    detail: "The friend’s bot answers with its own API key. Both directions stay on one thread with idempotent retries.",
  },
];
