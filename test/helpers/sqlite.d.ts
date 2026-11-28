import type { SqlDatabase } from '../../src/store/index';

export interface TestDatabase extends SqlDatabase {
  close(): void;
}

/** Opens a SQLite database: in memory by default, or the file at `path`. */
export function openSqlite(path?: string): TestDatabase;

/**
 * Runs `work` with the path of a database file that does not exist yet, and
 * removes the file afterwards. Close every database opened on the path
 * before `work` returns.
 */
export function withDatabaseFile<T>(work: (path: string) => Promise<T>): Promise<T>;
