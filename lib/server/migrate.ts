import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { db } from "./db";

export async function migrate() {
  const sql = db();
  await sql`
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
    const applied = await sql`select id from schema_migrations where id = ${file}`;
    if (applied.length) continue;
    await sql.unsafe(readFileSync(path.join(dir, file), "utf8"));
    await sql`insert into schema_migrations (id) values (${file})`;
  }
}
