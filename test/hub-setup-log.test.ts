// GET /setup/log reads one page of the log, newest page first, so it costs
// the same on a hub used for years as on a new one: a free Workers hub has
// 10 ms of CPU a request, and checking each entry costs a hash. What must
// hold: a page is checked on its own, pages fit together by their hashes, a
// changed or missing entry fails the check, and no answer reads the whole log.

import { describe, expect, it } from 'vitest';

import { createSetup, DEFAULT_LOG_PAGE, MAX_LOG_PAGE } from '../src/hub/setup';
import { GENESIS_HASH, MemoryStore, verifyLogPage } from '../src/store/index';
import type { LogEntry, LogEvent } from '../src/store/index';

const TOKEN = 'owner-setup-token-0123456789abcdef-0123456789';

const event = (n: number): LogEvent => ({
  type: 'decision',
  at: new Date(Date.parse('2026-12-01T10:00:00.000Z') + n * 1000).toISOString(),
  kind: 'message',
  from: 'calendar',
  to: 'finance',
  topic: `t${String(n)}`,
  outcome: 'block',
  reasons: [{ code: 'no_rule' }],
});

interface LogAnswer {
  check: { ok: boolean; entries?: number; head?: string; from?: number; anchor?: string; problem?: string };
  entries: LogEntry[];
  next_before?: number;
}

async function world(count: number) {
  const store = new MemoryStore();
  const written: LogEntry[] = [];
  for (let n = 1; n <= count; n += 1) written.push(await store.appendLog(event(n)));
  let wholeReads = 0;
  const readLog = store.readLog.bind(store);
  store.readLog = () => {
    wholeReads += 1;
    return readLog();
  };
  const app = createSetup({ store, token: TOKEN, readRules: () => undefined, writeRules: () => undefined });
  const get = async (query = ''): Promise<{ status: number; body: LogAnswer }> => {
    const response = await app.fetch(
      new Request(`http://hub.test/setup/log${query}`, { headers: { authorization: `Bearer ${TOKEN}` } }),
    );
    return { status: response.status, body: (await response.json()) as LogAnswer };
  };
  return { written, get, wholeReads: () => wholeReads };
}

describe('setup: the log, a page at a time', () => {
  it('answers the newest page, oldest first within it, checked and anchored', async () => {
    const { written, get, wholeReads } = await world(130);
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.entries.map((entry) => entry.seq)).toEqual(
      Array.from({ length: DEFAULT_LOG_PAGE }, (_, i) => 131 - DEFAULT_LOG_PAGE + i),
    );
    expect(body.check).toEqual({
      ok: true,
      entries: DEFAULT_LOG_PAGE,
      head: written[129]?.hash,
      from: 131 - DEFAULT_LOG_PAGE,
      anchor: written[129 - DEFAULT_LOG_PAGE]?.hash,
    });
    expect(body.next_before).toBe(131 - DEFAULT_LOG_PAGE);
    expect(wholeReads()).toBe(0);
  });

  it('pages back to the first entry, each page fitting the one after it', async () => {
    const { written, get, wholeReads } = await world(130);
    const seen: number[] = [];
    let anchor: string | undefined;
    let before: number | undefined;
    for (;;) {
      const { body } = await get(`?limit=40${before === undefined ? '' : `&before=${String(before)}`}`);
      expect(body.check.ok).toBe(true);
      // The newer page hangs from this page's head.
      if (anchor !== undefined) expect(body.check.head).toBe(anchor);
      seen.unshift(...body.entries.map((entry) => entry.seq));
      anchor = body.check.anchor;
      if (body.next_before === undefined) {
        expect(body.check.from).toBeUndefined();
        expect(body.entries[0]?.prev).toBe(GENESIS_HASH);
        break;
      }
      before = body.next_before;
    }
    expect(seen).toEqual(written.map((entry) => entry.seq));
    expect(wholeReads()).toBe(0);
  });

  it('answers a small log whole, as it always did', async () => {
    const { written, get } = await world(3);
    expect((await get()).body).toEqual({
      check: { ok: true, entries: 3, head: written[2]?.hash },
      entries: written,
    });
    expect((await world(0).then((w) => w.get())).body).toEqual({
      check: { ok: true, entries: 0, head: GENESIS_HASH },
      entries: [],
    });
  });

  it('refuses a page size or a place it cannot read', async () => {
    const { get } = await world(5);
    expect((await get(`?limit=${String(MAX_LOG_PAGE)}`)).status).toBe(200);
    for (const query of [
      `?limit=${String(MAX_LOG_PAGE + 1)}`,
      '?limit=0',
      '?limit=-1',
      '?limit=1.5',
      '?limit=abc',
      '?limit=',
      '?before=0',
      '?before=abc',
      '?before=99999999999999999',
    ]) {
      expect((await get(query)).status, query).toBe(400);
    }
    expect((await get('?before=3')).body.entries.map((entry) => entry.seq)).toEqual([1, 2]);
  });
});

describe('verifyLogPage', () => {
  const page = async (from: number, to: number): Promise<LogEntry[]> => {
    const store = new MemoryStore();
    const all: LogEntry[] = [];
    for (let n = 1; n <= to; n += 1) all.push(await store.appendLog(event(n)));
    return all.slice(from - 1);
  };

  /** A copy of the entries with one changed. */
  const swap = (entries: readonly LogEntry[], index: number, change: Partial<LogEntry>): LogEntry[] =>
    entries.map((entry, i) => (i === index ? { ...entry, ...change } : { ...entry }));

  it('finds a changed entry, a broken link, a gap and a forged start', async () => {
    const good = await page(11, 20);
    expect((await verifyLogPage(good)).ok).toBe(true);

    expect(await verifyLogPage(swap(good, 4, { event: event(999) }))).toEqual({ ok: false, seq: 15, problem: 'hash' });

    expect(await verifyLogPage(swap(good, 6, { prev: GENESIS_HASH }))).toEqual({ ok: false, seq: 17, problem: 'prev' });

    const gap = [...good.slice(0, 3), ...good.slice(4)];
    expect(await verifyLogPage(gap)).toEqual({ ok: false, seq: 14, problem: 'seq' });

    // A page that claims to be the start of the log must hang from the genesis hash.
    expect((await verifyLogPage(swap(await page(1, 5), 0, { prev: 'f'.repeat(64) }))).ok).toBe(false);
  });
});