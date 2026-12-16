/**
 * Demo mode: the dashboard runs on the seed data in ui/mock with no backend.
 * Only for screenshots and design review. It is on only when the build sets
 * NEXT_PUBLIC_BOTLINE_DEMO=1 (inlined at build time, so a normal build can't
 * be switched into it at runtime). Production builds leave it unset and never
 * import the seed data into what they show.
 */
export const DEMO = process.env.NEXT_PUBLIC_BOTLINE_DEMO === "1";
