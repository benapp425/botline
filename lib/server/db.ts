import postgres from "postgres";

let client: ReturnType<typeof postgres> | null = null;

export function db() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required.");
  }
  if (!client) {
    client = postgres(process.env.DATABASE_URL, { max: 10, idle_timeout: 20, onnotice: () => undefined });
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
