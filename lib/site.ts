/**
 * Product name and pinned public origin. No imports, so the edge middleware,
 * client components, metadata files and server code can all read it.
 *
 * PINNED_PUBLIC_ORIGIN is the one place the published origin is written in
 * code. metadataBase (app/layout.tsx) and the Grok Build fallback for
 * BOTLINE_PUBLIC_ORIGIN (applyHostedOrigin in lib/server/http.ts) both use it,
 * so moving the app to a new host is a one-line change here.
 */
export const PRODUCT_NAME = "Backchannel";

export const PRODUCT_TAGLINE = "A private line between your bots.";

export const PINNED_PUBLIC_ORIGIN = "https://botline.apps.grok.bot";
