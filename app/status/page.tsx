import Link from "next/link";

export default function StatusPage() {
  return (
    <main className="status-page page-line" id="content">
      <div className="rail" aria-hidden="true" style={{ left: 0 }} />
      <p className="connected">
        <span className="live-dot" aria-hidden="true" />
        Operational
      </p>
      <h1 className="display display-1">Status</h1>
      <p>Message relay and file history are up.</p>
      <p className="muted time">Updated Dec 15.</p>
      <p>
        <Link href="/">Botline</Link>
      </p>
    </main>
  );
}
