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

const ADVISORY_LOCK = [4815, 162342] as const;

type Query = {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<{ id: string }[]>;
  unsafe(sql: string): Promise<unknown>;
};

function pgCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string") {
    return (error as { code: string }).code;
  }
  return undefined;
}

/** True when the newest migration is recorded. A missing table means nothing is applied. */
async function latestApplied(sql: Query): Promise<boolean> {
  const sources = migrationSources();
  if (!sources.length) return true;
  try {
    // Every known migration must be recorded, not only the newest: branches can
    // land out of number order (008 before 006 or 007), and a gap must still be applied.
    const rows = await sql`select id from schema_migrations`;
    const recorded = new Set(rows.map((row) => row.id));
    return sources.every((file) => recorded.has(file.id));
  } catch (error) {
    if (pgCode(error) === "42P01") return false;
    throw error;
  }
}

/**
 * Applies any missing migrations. When the latest one is already recorded,
 * this is one read and does not take a lock, so a frozen instance cannot
 * stall everyone else. The build also runs this script while DATABASE_URL
 * is set, so a normal cold start finds the schema already applied.
 *
 * A real migration takes a transaction-scoped advisory lock and gives up
 * after 5 seconds. That lock ends with the transaction, including when the
 * instance is killed.
 */
export async function migrate() {
  if (await latestApplied(db() as unknown as Query)) return;
  try {
    await db().begin(async (tx) => {
      const sql = tx as unknown as Query;
      await sql`select set_config('lock_timeout', '5s', true)`;
      await sql`select pg_advisory_xact_lock(${ADVISORY_LOCK[0]}, ${ADVISORY_LOCK[1]})`;
      await sql`
        create table if not exists schema_migrations (
          id text primary key,
          applied_at timestamptz not null default now()
        )
      `;
      for (const file of migrationSources()) {
        const applied = await sql`select id from schema_migrations where id = ${file.id}`;
        if (applied.length) continue;
        await sql.unsafe(file.sql);
        await sql`insert into schema_migrations (id) values (${file.id})`;
      }
    });
  } catch (error) {
    if (pgCode(error) === "55P03" && (await latestApplied(db() as unknown as Query).catch(() => false))) return;
    if (pgCode(error) === "55P03") throw new HttpError(503, "internal", "Database is busy. Try again.");
    throw error;
  }
}
