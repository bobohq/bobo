// The OAuth library keeps its records (clients, grants, tokens) in what it
// expects to be a Workers KV namespace. This gives it one, over the hub's own
// store: the same key-value space as the owner's passkeys, under `oauth:`.
// Storage only. No OAuth logic lives here.
//
// It answers the four calls the library makes (`get`, `put`, `delete`,
// `list`) and refuses anything else. Workers KV is eventually consistent; the
// hub's store is not, which is stricter than what the library is written for:
// a used code or a revoked token is gone at once.
//
// Key metadata is not kept. The library writes some on grants to list them
// faster, and reads the record itself when it is missing.

import type { Store } from '../store';

/** Where the library's records live in the store. */
export const OAUTH_PREFIX = 'oauth:';

/** The most keys one `list` call returns, as in Workers KV. */
const MAX_LIST = 1000;

interface PutOptions {
  /** Seconds since 1970. */
  expiration?: number;
  /** Seconds from now. */
  expirationTtl?: number;
  metadata?: unknown;
}

interface ListOptions {
  prefix?: string | null;
  limit?: number;
  cursor?: string | null;
}

interface ListResult {
  keys: { name: string }[];
  list_complete: boolean;
  cursor?: string;
  cacheStatus: null;
}

/** The part of a KV namespace the OAuth library uses. */
export interface OAuthKv {
  get(key: string, options?: string | { type?: string }): Promise<unknown>;
  put(key: string, value: unknown, options?: PutOptions): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: ListOptions): Promise<ListResult>;
}

export function oauthKv(store: Store, now: () => Date): OAuthKv {
  const at = (): number => now().getTime();
  return {
    async get(key, options) {
      const type = typeof options === 'string' ? options : (options?.type ?? 'text');
      if (type !== 'text' && type !== 'json') throw new Error(`oauthKv: no get of type ${type}`);
      const value = await store.kvGet(OAUTH_PREFIX + key, at());
      if (value === undefined) return null;
      return type === 'json' ? (JSON.parse(value) as unknown) : value;
    },

    async put(key, value, options = {}) {
      if (typeof value !== 'string') throw new Error('oauthKv: only text can be stored');
      const expiresAt =
        options.expiration !== undefined
          ? options.expiration * 1000
          : options.expirationTtl !== undefined
            ? at() + options.expirationTtl * 1000
            : undefined;
      await store.kvPut(OAUTH_PREFIX + key, value, expiresAt);
    },

    async delete(key) {
      await store.kvDelete(OAUTH_PREFIX + key);
    },

    async list(options = {}) {
      const prefix = options.prefix ?? '';
      const limit = Math.max(1, Math.min(options.limit ?? MAX_LIST, MAX_LIST));
      const cursor = options.cursor ?? undefined;
      // One more than asked, to know whether there is another page.
      const entries = await store.kvList(OAUTH_PREFIX + prefix, at(), {
        limit: limit + 1,
        ...(cursor === undefined || cursor === '' ? {} : { after: OAUTH_PREFIX + cursor }),
      });
      const keys = entries
        .slice(0, limit)
        .map((entry) => ({ name: entry.key.slice(OAUTH_PREFIX.length) }));
      const last = keys[keys.length - 1];
      return entries.length > limit && last !== undefined
        ? { keys, list_complete: false, cursor: last.name, cacheStatus: null }
        : { keys, list_complete: true, cacheStatus: null };
    },
  };
}
