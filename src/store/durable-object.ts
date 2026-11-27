// Puts the SQLite store behind a Durable Object's storage. The object must be
// SQLite-backed: listed under `new_sqlite_classes` in the Worker's migrations.
//
// One Durable Object runs in one place and handles its requests one by one,
// so every bot sees the same bots, messages and log.

import { SqlStore, type SqlDatabase, type SqlRow, type SqlValue } from './sql';

/**
 * The part of a Durable Object's storage this adapter uses: `ctx.storage`.
 * It is spelled out here so that `src/` needs no Workers types. A real
 * `DurableObjectStorage` fits it.
 */
export interface DurableObjectSqlStorage {
  readonly sql: {
    exec(query: string, ...bindings: SqlValue[]): { toArray(): SqlRow[] };
  };
  transactionSync<T>(closure: () => T): T;
}

export function durableObjectDatabase(storage: DurableObjectSqlStorage): SqlDatabase {
  return {
    query: (sql, params = []) => storage.sql.exec(sql, ...params).toArray(),
    transaction: (work) => storage.transactionSync(work),
  };
}

/** The store of a hub that lives in one Durable Object. Call it once, when the object starts. */
export function durableObjectStore(storage: DurableObjectSqlStorage): SqlStore {
  return new SqlStore(durableObjectDatabase(storage));
}
