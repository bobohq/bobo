// The OAuth library keeps its records through a view of the hub's store that
// looks like Workers KV. These tests hold the view to what KV does for the
// calls the library makes, on the memory adapter and the SQL one.

import { describe, expect, it } from 'vitest';

import { OAUTH_PREFIX, oauthKv } from '../src/hub/index';
import { MemoryStore, SqlStore, type Store } from '../src/store/index';
import { openSqlite } from './helpers/sqlite';

const START = Date.parse('2026-12-01T10:00:00.000Z');

const adapters: [string, () => Store][] = [
  ['memory', () => new MemoryStore()],
  ['sql', () => new SqlStore(openSqlite())],
];

for (const [name, make] of adapters) {
  describe(`the OAuth library's records, in the ${name} store`, () => {
    const world = () => {
      const clock = { now: START };
      const store = make();
      return { clock, store, kv: oauthKv(store, () => new Date(clock.now)) };
    };

    it('gets back what was put, as text or as JSON, and null for nothing', async () => {
      const { kv } = world();
      await kv.put('client:abc', JSON.stringify({ clientId: 'abc' }));
      expect(await kv.get('client:abc')).toBe('{"clientId":"abc"}');
      expect(await kv.get('client:abc', 'text')).toBe('{"clientId":"abc"}');
      expect(await kv.get('client:abc', { type: 'json' })).toEqual({ clientId: 'abc' });
      expect(await kv.get('client:none', { type: 'json' })).toBeNull();
      await kv.delete('client:abc');
      expect(await kv.get('client:abc')).toBeNull();
    });

    it('keeps its records under its own prefix, apart from the owner\'s', async () => {
      const { kv, store, clock } = world();
      await store.kvPut('owner:passkey:x', '{}');
      await kv.put('grant:calendar:1', '{}');
      expect((await store.kvList('', clock.now, { limit: 10 })).map((entry) => entry.key)).toEqual([
        `${OAUTH_PREFIX}grant:calendar:1`,
        'owner:passkey:x',
      ]);
      expect((await kv.list()).keys).toEqual([{ name: 'grant:calendar:1' }]);
      expect(await kv.get('owner:passkey:x')).toBeNull();
    });

    it('forgets a record when its time is up, by TTL or by moment', async () => {
      const { kv, clock } = world();
      await kv.put('token:a', 'one', { expirationTtl: 60 });
      await kv.put('token:b', 'two', { expiration: START / 1000 + 120 });
      await kv.put('token:c', 'three');
      clock.now = START + 59_000;
      expect(await kv.get('token:a')).toBe('one');
      clock.now = START + 60_000;
      expect(await kv.get('token:a')).toBeNull();
      expect((await kv.list({ prefix: 'token:' })).keys.map((key) => key.name)).toEqual(['token:b', 'token:c']);
      clock.now = START + 120_000;
      expect(await kv.get('token:b')).toBeNull();
      expect(await kv.get('token:c')).toBe('three');
    });

    it('lists by prefix, in pages that follow each other', async () => {
      const { kv } = world();
      for (const id of ['5', '1', '3', '2', '4']) await kv.put(`grant:muse:${id}`, id);
      await kv.put('grant:grok:1', 'x');
      const first = await kv.list({ prefix: 'grant:muse:', limit: 2 });
      expect(first).toEqual({
        keys: [{ name: 'grant:muse:1' }, { name: 'grant:muse:2' }],
        list_complete: false,
        cursor: 'grant:muse:2',
        cacheStatus: null,
      });
      const second = await kv.list({ prefix: 'grant:muse:', limit: 2, cursor: first.cursor ?? null });
      expect(second.keys.map((key) => key.name)).toEqual(['grant:muse:3', 'grant:muse:4']);
      const last = await kv.list({ prefix: 'grant:muse:', limit: 2, cursor: second.cursor ?? null });
      expect(last).toEqual({ keys: [{ name: 'grant:muse:5' }], list_complete: true, cacheStatus: null });
      expect((await kv.list({ prefix: 'grant:muse:', limit: 5 })).list_complete).toBe(true);
    });

    it('treats a prefix as text, not a pattern', async () => {
      const { kv } = world();
      await kv.put('grant:a%:1', 'x');
      await kv.put('grant:ab:1', 'x');
      await kv.put('grant:a_:1', 'x');
      expect((await kv.list({ prefix: 'grant:a%' })).keys).toEqual([{ name: 'grant:a%:1' }]);
      expect((await kv.list({ prefix: 'grant:a_' })).keys).toEqual([{ name: 'grant:a_:1' }]);
    });

    it('refuses what it was not made for', async () => {
      const { kv } = world();
      await expect(kv.put('client:x', new Uint8Array([1]))).rejects.toThrow();
      await expect(kv.get('client:x', { type: 'arrayBuffer' })).rejects.toThrow();
      await expect(kv.get('client:x', 'stream')).rejects.toThrow();
    });
  });
}
