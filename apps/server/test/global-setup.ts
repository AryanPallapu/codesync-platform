import pg from 'pg';
import { runMigrations } from '../src/db/migrate.ts';
import { DATABASE_URL } from './helpers.ts';

export default async function setup(): Promise<void> {
  await runMigrations(DATABASE_URL);
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  await client.query('truncate users, projects cascade');
  await client.end();
}
