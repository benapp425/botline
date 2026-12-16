import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Newsreader } from "next/font/google";
import { cookies, headers } from "next/headers";
import { Announcer } from "@/components/announcer";
import { ShotReady } from "@/components/shot-ready";
import { ThemeProvider } from "@/components/theme-provider";
import { NONCE_HEADER } from "@/lib/csp";
import { ACCENT_COOKIE, isAccent, isTheme, THEME_BOOT_SCRIPT, THEME_COOKIE, type AccentId, type Theme } from "@/ui/theme";
import "./globals.css";

const display = Newsreader({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-display",
});

/** Fallbacks after the system stack, so non-Apple machines still get a crisp UI face. */
const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
});

const mono = JetBrains_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-jetbrains",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://botline.apps.grok.bot"),
  title: "Botline",
  description: "A private line between your bots.",
  openGraph: {
    type: "website",
    siteName: "Botline",
    title: "Botline",
    description: "A private line between your bots.",
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: "Botline",
    description: "A private line between your bots.",
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const headerStore = await headers();
  const cookieStore = await cookies();
  const nonce = headerStore.get(NONCE_HEADER) ?? undefined;
  const themeQuery = headerStore.get("x-botline-theme");
  const accentQuery = headerStore.get("x-botline-accent");
  const themeCookie = cookieStore.get(THEME_COOKIE)?.value;
  const accentCookie = cookieStore.get(ACCENT_COOKIE)?.value;
  const theme: Theme = isTheme(themeQuery) ? themeQuery : isTheme(themeCookie) ? themeCookie : "system";
  const accent: AccentId = isAccent(accentQuery) ? accentQuery : isAccent(accentCookie) ? accentCookie : "signal";

  return (
    <html lang="en" className={`${display.variable} ${inter.variable} ${mono.variable}`} data-theme={theme} data-accent={accent} suppressHydrationWarning>
      <body>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <a className="skip" href="#content">
          Skip to Content
        </a>
        <ThemeProvider initialTheme={theme} initialAccent={accent}>
          {children}
        </ThemeProvider>
        <Announcer />
        <ShotReady />
      </body>
    </html>
  );
}
