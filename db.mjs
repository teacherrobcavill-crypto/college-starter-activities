import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { createSqliteStore as createStoreFromSql, uid } from './lib/sqlite-store.mjs';

export { uid };

/**
 * Node.js `node:sqlite` adapter over the unified SQLite store in `lib/sqlite-store.mjs`.
 */
export function createSqliteStore(
  dbPath = path.join(process.cwd(), 'data', 'starters.db'),
  options = {}
) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');

  const sql = {
    exec(query, ...params) {
      const trimmed = query.trim().toUpperCase();
      if (trimmed.startsWith('SELECT')) {
        const rows = db.prepare(query).all(...params);
        return { toArray: () => rows };
      }
      db.prepare(query).run(...params);
      return { toArray: () => [] };
    },
  };

  return createStoreFromSql(sql, { ...options, close: () => db.close() });
}
