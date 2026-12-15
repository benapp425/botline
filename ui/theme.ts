export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const ACCENTS = [
  { id: "green", name: "Green", light: "#1F6F5C", dark: "#5FBFA4" },
  { id: "blue", name: "Blue", light: "#1A4F86", dark: "#8EB4DE" },
  { id: "violet", name: "Violet", light: "#5C3C78", dark: "#C7B0D8" },
  { id: "slate", name: "Slate", light: "#3A4654", dark: "#B7C2CC" },
  { id: "olive", name: "Olive", light: "#4A5528", dark: "#C5CD8C" },
  { id: "umber", name: "Umber", light: "#6B4330", dark: "#E0B396" },
] as const;

export type AccentId = (typeof ACCENTS)[number]["id"];

export const THEME_COOKIE = "botline_appearance_v1";
export const ACCENT_COOKIE = "botline_accent_v1";

export function isTheme(value: string | null | undefined): value is Theme {
  return value === "system" || value === "light" || value === "dark";
}

export function isAccent(value: string | null | undefined): value is AccentId {
  return ACCENTS.some((accent) => accent.id === value);
}

export const THEME_BOOT_SCRIPT = `(function(){try{var q=new URLSearchParams(location.search);var theme=q.get("theme");var accent=q.get("accent");var tm=document.cookie.match(/(?:^|; )botline_appearance_v1=([^;]+)/);var am=document.cookie.match(/(?:^|; )botline_accent_v1=([^;]+)/);if(theme!=="light"&&theme!=="dark"&&theme!=="system"){theme=tm?decodeURIComponent(tm[1]):"system";}if(theme!=="light"&&theme!=="dark"&&theme!=="system")theme="system";var ok={green:1,blue:1,violet:1,slate:1,olive:1,umber:1};if(!ok[accent])accent=am?decodeURIComponent(am[1]):"green";if(!ok[accent])accent="green";var el=document.documentElement;el.dataset.theme=theme;el.dataset.accent=accent;}catch(e){}})();`;
