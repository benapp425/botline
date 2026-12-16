import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { db } from "./db";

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
    const dir = path.join(process.cwd(), "migrations");
    const files = readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .sort();
    for (const file of files) {
      const applied = await reserved`select id from schema_migrations where id = ${file}`;
      if (applied.length) continue;
      await reserved.unsafe(readFileSync(path.join(dir, file), "utf8"));
      await reserved`insert into schema_migrations (id) values (${file})`;
    }
  } finally {
    await reserved`select pg_advisory_unlock(4815, 162342)`.catch(() => undefined);
    reserved.release();
  }
}
