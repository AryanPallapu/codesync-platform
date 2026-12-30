import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;
/** A Db or an open transaction. */
export type Queryable = Pick<Db, 'select' | 'insert' | 'update' | 'delete'>;

export function connect(url: string): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString: url, max: 20 });
  return { db: drizzle(pool, { schema, casing: 'snake_case' }), pool };
}

/** Postgres reports a duplicate key with this code; Drizzle wraps the original error. */
export function isUniqueViolation(error: unknown): boolean {
  const cause = error instanceof Error && error.cause ? error.cause : error;
  return typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === '23505';
}
