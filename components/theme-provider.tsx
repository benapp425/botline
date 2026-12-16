"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { ACCENT_COOKIE, THEME_COOKIE, type AccentId, type Theme } from "@/ui/theme";

type ThemeApi = {
  theme: Theme;
  accent: AccentId;
  setTheme: (theme: Theme) => void;
  setAccent: (accent: AccentId) => void;
};

const ThemeContext = createContext<ThemeApi | null>(null);

function writeCookie(name: string, value: string) {
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
}

export function ThemeProvider({
  initialTheme,
  initialAccent,
  children,
}: {
  initialTheme: Theme;
  initialAccent: AccentId;
  children: ReactNode;
}) {
  const [theme, setThemeState] = useState(initialTheme);
  const [accent, setAccentState] = useState(initialAccent);
  const api = useMemo<ThemeApi>(
    () => ({
      theme,
      accent,
      setTheme: (next) => {
        document.documentElement.dataset.theme = next;
        writeCookie(THEME_COOKIE, next);
        setThemeState(next);
      },
      setAccent: (next) => {
        document.documentElement.dataset.accent = next;
        writeCookie(ACCENT_COOKIE, next);
        setAccentState(next);
      },
    }),
    [theme, accent],
  );
  return <ThemeContext.Provider value={api}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeApi {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("Theme missing");
  return value;
}
