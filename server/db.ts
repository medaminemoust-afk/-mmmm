import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrations } from './migrations';

export interface Database {
  db: DatabaseSync;
  file: string;
  /** Highest applied migration version. */
  version: number;
}

/**
 * Opens (and creates if needed) the SQLite file and brings the schema up to date.
 * `AGHANI_DB` overrides the path; tests pass ':memory:'.
 */
export function openDatabase(file = process.env.AGHANI_DB || resolve(process.cwd(), 'data', 'aghani.db')): Database {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });

  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  )`);

  const appliedRows = db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[];
  const applied = new Set(appliedRows.map((row) => Number(row.version)));

  let version = 0;
  for (const migration of migrations) {
    version = Math.max(version, migration.version);
    if (applied.has(migration.version)) continue;

    db.exec('BEGIN');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, Date.now());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(
        `Migration ${migration.version} (${migration.name}) failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    console.log(`[db] migration ${migration.version} applied — ${migration.name}`);
  }

  return { db, file, version };
}
