import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Newsreader } from "next/font/google";
import { cookies, headers } from "next/headers";
import { Announcer } from "@/components/announcer";
import { ShotReady } from "@/components/shot-ready";
import { ThemeProvider } from "@/components/theme-provider";
import { NONCE_HEADER } from "@/lib/csp";
import { PINNED_PUBLIC_ORIGIN, PRODUCT_NAME, PRODUCT_TAGLINE } from "@/lib/site";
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
  metadataBase: new URL(PINNED_PUBLIC_ORIGIN),
  applicationName: PRODUCT_NAME,
  title: PRODUCT_NAME,
  description: PRODUCT_TAGLINE,
  openGraph: {
    type: "website",
    siteName: PRODUCT_NAME,
    title: PRODUCT_NAME,
    description: PRODUCT_TAGLINE,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: PRODUCT_NAME,
    description: PRODUCT_TAGLINE,
  },
  appleWebApp: { title: PRODUCT_NAME },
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
