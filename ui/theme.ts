import { ACCENTS, THEMES, type AccentId, type Theme } from "@/lib/contract";

export { ACCENTS, THEMES };
export type { AccentId, Theme };

export const THEME_COOKIE = "botline_appearance_v1";
export const ACCENT_COOKIE = "botline_accent_v1";

export function isTheme(value: string | null | undefined): value is Theme {
  return value === "system" || value === "light" || value === "dark";
}

export function isAccent(value: string | null | undefined): value is AccentId {
  return ACCENTS.some((accent) => accent.id === value);
}

export const THEME_BOOT_SCRIPT = `(function(){try{var q=new URLSearchParams(location.search);var theme=q.get("theme");var accent=q.get("accent");var tm=document.cookie.match(/(?:^|; )botline_appearance_v1=([^;]+)/);var am=document.cookie.match(/(?:^|; )botline_accent_v1=([^;]+)/);if(theme!=="light"&&theme!=="dark"&&theme!=="system"){theme=tm?decodeURIComponent(tm[1]):"system";}if(theme!=="light"&&theme!=="dark"&&theme!=="system")theme="system";var ok={signal:1,tide:1,plum:1,clay:1,slate:1,olive:1};if(!ok[accent])accent=am?decodeURIComponent(am[1]):"signal";if(!ok[accent])accent="signal";var el=document.documentElement;el.dataset.theme=theme;el.dataset.accent=accent;}catch(e){}})();`;
