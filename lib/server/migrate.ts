import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { HttpError } from "../http-error";
import { startupErrorMessage } from "./errors";
import { EMBEDDED_MIGRATIONS } from "./migration-files";
import { db } from "./db";
import { logError } from "./http";

type MigrationFile = { id: string; sql: string };

function embeddedMigrations(): MigrationFile[] {
  return Object.keys(EMBEDDED_MIGRATIONS)
    .sort()
    .map((id) => ({ id, sql: EMBEDDED_MIGRATIONS[id] ?? "" }));
}

/**
 * SQL files next to the process win when the directory is complete.
 * A serverless image sometimes omits that directory, so the copies in
 * migration-files.ts are the fallback.
 */
export function migrationSources(): MigrationFile[] {
  const embedded = embeddedMigrations();
  const dirs = [
    path.join(process.cwd(), "migrations"),
    path.join(__dirname, "../../migrations"),
    path.join(__dirname, "../../../migrations"),
  ];
  for (const dir of dirs) {
    try {
      const files = readdirSync(dir)
        .filter((file) => file.endsWith(".sql"))
        .sort();
      if (files.length < embedded.length) continue;
      return files.map((file) => ({ id: file, sql: readFileSync(path.join(dir, file), "utf8") }));
    } catch {
      // This layout has no migrations directory.
    }
  }
  return embedded;
}

let pending: Promise<void> | null = null;

/** Applies migrations once per process. A failed attempt can be retried. */
export function ensureMigrated(): Promise<void> {
  if (!pending) {
    pending = migrate().catch((error: unknown) => {
      pending = null;
      if (error instanceof HttpError) throw error;
      logError("migrate", error);
      throw new HttpError(500, "internal", startupErrorMessage(error));
    });
  }
  return pending;
}

export async function migrate() {
  const reserved = await db().reserve();
  try {
    await reserved`select pg_advisory_lock(4815, 162342)`;
    await reserved`
      create table if not exists schema_migrations (
        id text primary key,
        applied_at timestamptz not null default now()
      )
    `;
    for (const file of migrationSources()) {
      const applied = await reserved`select id from schema_migrations where id = ${file.id}`;
      if (applied.length) continue;
      await reserved.unsafe(file.sql);
      await reserved`insert into schema_migrations (id) values (${file.id})`;
    }
  } finally {
    await reserved`select pg_advisory_unlock(4815, 162342)`.catch(() => undefined);
    reserved.release();
  }
}
