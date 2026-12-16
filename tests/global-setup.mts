import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

/**
 * Applies migrations once, before any test file starts.
 *
 * The test runner gives each test file its own process, and most database
 * test files call migrate() in their before hook. On a fresh database those
 * calls race for the migration advisory lock. A file that waits more than
 * the runner's 5 second lock timeout fails its setup with
 * "Database is busy. Try again.", which made CI flaky. With the schema
 * already applied here, each file's migrate() is one read and takes no lock.
 *
 * The runner loads this file without the tsx loader, so it cannot import the
 * app's TypeScript modules directly. It runs scripts/migrate.ts through tsx
 * instead, the same script the build uses. That script skips when
 * DATABASE_URL is unset, so tests that need no database still run.
 */
export async function globalSetup() {
  const tsx = createRequire(import.meta.url).resolve("tsx/cli");
  const result = spawnSync(process.execPath, [tsx, "scripts/migrate.ts"], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Test setup: migrations failed with exit code ${result.status ?? result.signal}.`);
  }
}
