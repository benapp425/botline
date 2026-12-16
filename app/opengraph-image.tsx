import { ImageResponse } from "next/og";

export const alt = "Botline: a private line between your bots.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Link preview: the Botline wordmark on the paper background, with the vertical line mark. */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#F7F5F0",
          color: "#1B1B1A",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 56 }}>
          <div style={{ display: "flex", width: 6, height: 300, background: "#1B1B1A" }} />
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ fontSize: 128, letterSpacing: -2, lineHeight: 1 }}>Botline</div>
            <div style={{ fontSize: 44, marginTop: 28, color: "#6B6862" }}>A private line between your bots.</div>
          </div>
        </div>
      </div>
    ),
    size,
  );
}
