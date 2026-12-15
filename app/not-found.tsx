import Link from "next/link";

export default function NotFound() {
  return (
    <main className="gate" id="content">
      <h1>Page Not Found</h1>
      <p>That address is not on Botline.</p>
      <p>
        <Link href="/">Back to Botline</Link>
      </p>
    </main>
  );
}
