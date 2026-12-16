/**
 * One polite live region for the whole app. `announce` sets its text, so a
 * screen reader hears "Sent to Lumen." or "Approved Nettle." without focus
 * moving.
 */
export const ANNOUNCER_ID = "announcer";

export function Announcer() {
  return <div id={ANNOUNCER_ID} className="sr" role="status" aria-live="polite" aria-atomic="true" />;
}

export function announce(text: string) {
  if (typeof document === "undefined") return;
  const node = document.getElementById(ANNOUNCER_ID);
  if (!node) return;
  node.textContent = "";
  window.setTimeout(() => {
    node.textContent = text;
  }, 60);
}
