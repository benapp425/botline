import postgres from "postgres";

let client: ReturnType<typeof postgres> | null = null;

function databaseUrl(): string {
  // Bracket access so the bundler does not inline a build-time empty value.
  const url = process.env["DATABASE_URL"]?.trim() ?? "";
  if (!url) throw new Error("DATABASE_URL is required.");
  return url;
}

export function db() {
  if (!client) {
    const url = databaseUrl();
    const pooled = /pooler|pgbouncer/i.test(url);
    client = postgres(url, {
      // Serverless instances multiply this pool. Keep it small and short-lived
      // so a frozen instance cannot pin the database's connections.
      max: 3,
      idle_timeout: 10,
      max_lifetime: 300,
      connect_timeout: 5,
      connection: {
        statement_timeout: 10_000,
      },
      // Transaction poolers reject prepared statements.
      prepare: !pooled,
      onnotice: () => undefined,
    });
  }
  return client;
}

export type Sql = ReturnType<typeof db>;
export type Tx = postgres.TransactionSql;

export function query<T extends Record<string, unknown>>(
  strings: TemplateStringsArray,
  ...values: unknown[]
): Promise<T[]> {
  const sql = db() as unknown as (s: TemplateStringsArray, ...v: unknown[]) => Promise<T[]>;
  return sql(strings, ...values);
}

export function inList(values: readonly string[]) {
  const sql = db() as unknown as (values: readonly string[]) => unknown;
  return sql(values);
}
