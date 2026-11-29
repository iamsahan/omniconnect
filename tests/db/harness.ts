import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../supabase/migrations');

// Minimal stand-in for the parts of Supabase the migrations depend on.
const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.identities (user_id uuid, provider text, provider_id text);
  create table auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb not null default '{}'
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema auth to authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  grant execute on function auth.uid() to authenticated, service_role;
`;

export type Db = PGlite;

export async function createDatabase(): Promise<Db> {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
  }
  return db;
}

export async function createUser(db: Db, id: string, email: string, name = ''): Promise<void> {
  await db.query('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)', [
    id,
    email,
    { full_name: name },
  ]);
}

/** Runs SQL as an authenticated Supabase user (RLS applies). */
export async function asUser<T = Record<string, unknown>>(
  db: Db,
  userId: string,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role authenticated; set local request.jwt.claim.sub = '${userId}';`);
    const result = await tx.query<T>(sql, params);
    return result.rows;
  });
}

/** Runs SQL as the anon role (signed-out browser). */
export async function asAnon<T = Record<string, unknown>>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role anon;`);
    const result = await tx.query<T>(sql, params);
    return result.rows;
  });
}

/** Runs SQL as service_role, the role Edge Functions use. */
export async function asService<T = Record<string, unknown>>(
  db: Db,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role service_role;`);
    const result = await tx.query<T>(sql, params);
    return result.rows;
  });
}
