import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { PRODUCT_NAME, PRODUCT_TAGLINE } from "@/lib/site";

export const alt = `${PRODUCT_NAME}: a private line between your bots.`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** The header lockup at 4x: 128 px ringed mark, 36 px gap, wordmark at scale 1.4. */
const MARK = 128;
const GAP = 36;
const WORD = { width: Math.round(504.94 * 1.4), height: Math.round(106.41 * 1.4) };

async function svgData(name: string): Promise<string> {
  const svg = await readFile(join(process.cwd(), "public", "brand", name));
  return `data:image/svg+xml;base64,${svg.toString("base64")}`;
}

/** Link preview: the Backchannel lockup and tagline on the paper background. */
export default async function OpengraphImage() {
  const [mark, wordmark] = await Promise.all([svgData("mark-light.svg"), svgData("wordmark-light.svg")]);
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: "#F7F5F0",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: GAP }}>
          <img src={mark} alt="" width={MARK} height={MARK} />
          <img src={wordmark} alt="" width={WORD.width} height={WORD.height} />
        </div>
        <div style={{ display: "flex", fontSize: 44, marginTop: 44, color: "#6B6862" }}>{PRODUCT_TAGLINE}</div>
      </div>
    ),
    size,
  );
}
