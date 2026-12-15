/**
 * Platform sign-in hook.
 *
 * Core owns Grok Bot session verification. Replace `readOwnerSession`
 * with the platform session reader. Return null when nobody is signed in.
 * The dashboard layout then renders the sign-in gate and does not mount
 * the product UI. Do not add a second login, password, or passphrase here.
 *
 * Set BOTLINE_MOCK_SIGNED_OUT=1 to exercise the signed-out branch locally.
 */
export type OwnerSession = {
  owner_handle: string;
  bot_id: string;
};

export async function readOwnerSession(): Promise<OwnerSession | null> {
  if (process.env.BOTLINE_MOCK_SIGNED_OUT === "1") return null;
  return {
    owner_handle: "@maple.example",
    bot_id: "bot_harbor",
  };
}
