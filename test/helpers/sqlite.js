// A real SQLite database for the store tests, through Node's built-in driver.
// It is the test's stand-in for a Durable Object's storage: the same SQLite,
// reached through the same two calls the store uses.
//
// This file is JavaScript because the tests are typechecked without Node's
// types. Its types are in sqlite.d.ts.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Opens a database: in memory by default, or the file at `path`. */
export function openSqlite(path = ':memory:') {
  const db = new DatabaseSync(path);
  return {
    query(sql, params = []) {
      return db.prepare(sql).all(...params);
    },
    transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      let result;
      try {
        result = work();
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      db.exec('COMMIT');
      return result;
    },
    close() {
      db.close();
    },
  };
}

/**
 * Runs `work` with the path of a database file that does not exist yet, in a
 * folder of its own, and removes the folder afterwards. Close every database
 * opened on the path before `work` returns.
 */
export async function withDatabaseFile(work) {
  const folder = mkdtempSync(path.join(tmpdir(), 'bobo-store-'));
  try {
    return await work(path.join(folder, 'hub.sqlite'));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
