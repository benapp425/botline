import Link from "next/link";
import { PRODUCT_NAME } from "@/lib/site";

/**
 * The Backchannel lockup: the ringed "b" mark, then the wordmark SVG.
 * md is the header spec (32 px mark, 9 px gap, wordmark at scale 0.35, about
 * 177 x 37 px). lg is the same lockup at 1.25x for the sign-in and error
 * screens. sm is the dashboard sidebar: 20 px mark, 6 px gap (9 px scaled
 * from 32 to 20), wordmark at scale 0.2161 (109 x 23 px, a 14.8 px cap
 * height). Its underline (8.5 units) renders at 1.84 px, over the 1.5 px
 * floor, so the sidebar keeps the ringed mark.
 *
 * Each asset ships as a light and a dark file; globals.css shows the one that
 * matches data-theme, or prefers-color-scheme when the theme is "system".
 *
 * compact: in a header that also holds navigation, phones under 480 px show
 * the wordmark alone at scale 0.30 so the nav still fits.
 */
export type LockupSize = "sm" | "md" | "lg";

const WORDMARK_VIEWBOX = { width: 504.94, height: 106.41 };

export const LOCKUP_SIZES: Record<LockupSize, { mark: number; gap: number; scale: number }> = {
  sm: { mark: 20, gap: 6, scale: 0.2161 },
  md: { mark: 32, gap: 9, scale: 0.35 },
  lg: { mark: 40, gap: 11, scale: 0.4375 },
};

function Themed({ name, width, height }: { name: "mark" | "wordmark" | "avatar"; width: number; height: number }) {
  return (
    <>
      <img className="brand-light" src={`/brand/${name}-light.svg`} alt="" width={width} height={height} decoding="async" draggable={false} />
      <img className="brand-dark" src={`/brand/${name}-dark.svg`} alt="" width={width} height={height} decoding="async" draggable={false} />
    </>
  );
}

export function Wordmark({ href, size = "md", compact = false }: { href?: string; size?: LockupSize; compact?: boolean }) {
  const spec = LOCKUP_SIZES[size];
  const lockup = (
    <span className={`lockup lockup-${size}${compact ? " lockup-compact" : ""}`} role="img" aria-label={PRODUCT_NAME}>
      <span className="lockup-mark">
        <Themed name="mark" width={spec.mark} height={spec.mark} />
      </span>
      <span className="lockup-word">
        <Themed name="wordmark" width={Math.round(WORDMARK_VIEWBOX.width * spec.scale)} height={Math.round(WORDMARK_VIEWBOX.height * spec.scale)} />
      </span>
    </span>
  );
  if (!href) return lockup;
  return (
    <Link href={href} className="wordmark-link">
      {lockup}
    </Link>
  );
}

/** The ringed mark alone at 32 px, for the collapsed sidebar rail. */
export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <Themed name="mark" width={32} height={32} />
    </span>
  );
}

/**
 * The product avatar (ringed b on the tile), 32 px, for places where
 * Backchannel itself is a node, such as the relay on the landing page. Bots
 * keep their own generated marks (lib/bot-mark.ts).
 */
export function ProductAvatar() {
  return (
    <span className="brand-mark product-avatar" aria-hidden="true">
      <Themed name="avatar" width={32} height={32} />
    </span>
  );
}
