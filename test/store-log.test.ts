// The hash-chained log: every entry carries the hash of the one before it, and
// verifyLog() must notice any edit.

import { describe, expect, it } from 'vitest';

import {
  canonicalJson,
  GENESIS_HASH,
  MemoryStore,
  verifyLog,
  type DecisionEvent,
  type LogEntry,
} from '../src/store/index';
import { pipelineOnly, type PipelineEntry } from './helpers/log';

const event = (n: number, extra: Partial<DecisionEvent> = {}): DecisionEvent => ({
  type: 'decision',
  at: `2026-12-01T10:00:0${String(n)}.000Z`,
  kind: 'message',
  from: 'calendar',
  to: 'finance',
  topic: 'budget-check',
  outcome: 'block',
  reasons: [{ code: 'no_rule' }],
  ...extra,
});

async function logOf(count: number): Promise<PipelineEntry[]> {
  const store = new MemoryStore();
  for (let n = 0; n < count; n += 1) await store.appendLog(event(n));
  return pipelineOnly(await store.readLog());
}

const at = (entries: PipelineEntry[], index: number): PipelineEntry => {
  const entry = entries[index];
  if (entry === undefined) throw new Error(`no entry at ${String(index)}`);
  return entry;
};

describe('hash-chained log', () => {
  it('chains each entry to the one before it', async () => {
    const entries = await logOf(3);
    expect(entries.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(at(entries, 0).prev).toBe(GENESIS_HASH);
    expect(at(entries, 1).prev).toBe(at(entries, 0).hash);
    expect(at(entries, 2).prev).toBe(at(entries, 1).hash);
    for (const entry of entries) expect(entry.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('verifies an untouched log and reports its head', async () => {
    const entries = await logOf(3);
    expect(await verifyLog(entries)).toEqual({ ok: true, entries: 3, head: at(entries, 2).hash });
  });

  it('verifies an empty log', async () => {
    expect(await verifyLog([])).toEqual({ ok: true, entries: 0, head: GENESIS_HASH });
  });

  it('survives a trip through JSON, whatever the key order', async () => {
    const entries = await logOf(3);
    const stored = JSON.parse(JSON.stringify(entries)) as LogEntry[];
    const reordered = stored.map((entry) => ({
      event: Object.fromEntries(Object.entries(entry.event).reverse()) as unknown as DecisionEvent,
      hash: entry.hash,
      prev: entry.prev,
      seq: entry.seq,
    }));
    expect((await verifyLog(reordered)).ok).toBe(true);
  });

  it('keeps the chain whole when appends overlap', async () => {
    const store = new MemoryStore();
    await Promise.all(Array.from({ length: 25 }, (_, n) => store.appendLog(event(n % 10))));
    expect(await verifyLog(await store.readLog())).toMatchObject({ ok: true, entries: 25 });
  });

  describe('detects', () => {
    it('a changed outcome', async () => {
      const entries = await logOf(4);
      at(entries, 1).event.outcome = 'allow';
      expect(await verifyLog(entries)).toEqual({ ok: false, seq: 2, problem: 'hash' });
    });

    it('a changed reason', async () => {
      const entries = await logOf(4);
      at(entries, 2).event.reasons = [{ code: 'rule', rule: 0 }];
      expect(await verifyLog(entries)).toEqual({ ok: false, seq: 3, problem: 'hash' });
    });

    it('an added field', async () => {
      const entries = await logOf(2);
      at(entries, 0).event.message_id = 'made-up';
      expect(await verifyLog(entries)).toEqual({ ok: false, seq: 1, problem: 'hash' });
    });

    it('an entry rewritten with a matching hash of its own', async () => {
      // Whoever edits entry 2 can recompute its hash, but then entry 3 no
      // longer points at it.
      const entries = await logOf(3);
      const forger = new MemoryStore();
      await forger.appendLog(event(0));
      entries[1] = pipelineOnly([await forger.appendLog(event(1, { outcome: 'allow' }))])[0] ?? at(entries, 1);
      expect(await verifyLog(entries)).toEqual({ ok: false, seq: 3, problem: 'prev' });
    });

    it('a removed entry', async () => {
      const entries = await logOf(4);
      entries.splice(1, 1);
      expect(await verifyLog(entries)).toEqual({ ok: false, seq: 2, problem: 'seq' });
    });

    it('a removed first entry', async () => {
      const entries = await logOf(3);
      entries.shift();
      expect(await verifyLog(entries)).toEqual({ ok: false, seq: 1, problem: 'seq' });
    });

    it('entries in another order', async () => {
      const entries = await logOf(3);
      entries.reverse();
      expect((await verifyLog(entries)).ok).toBe(false);
    });

    it('renumbered entries after a removal', async () => {
      const entries = await logOf(4);
      entries.splice(1, 1);
      entries.forEach((entry, index) => {
        entry.seq = index + 1;
      });
      expect(await verifyLog(entries)).toEqual({ ok: false, seq: 2, problem: 'prev' });
    });

    it('a cut tail, when the expected head is known', async () => {
      const entries = await logOf(4);
      const head = at(entries, 3).hash;
      expect((await verifyLog(entries, head)).ok).toBe(true);
      entries.pop();
      expect((await verifyLog(entries)).ok).toBe(true);
      expect(await verifyLog(entries, head)).toEqual({ ok: false, seq: 3, problem: 'head' });
    });

    it('an event that cannot be hashed', async () => {
      const entries = await logOf(2);
      (at(entries, 0).event as unknown as Record<string, unknown>)['at'] = Number.NaN;
      expect(await verifyLog(entries)).toEqual({ ok: false, seq: 1, problem: 'hash' });
    });
  });
});

describe('canonicalJson', () => {
  it('sorts keys at every depth and drops undefined members', () => {
    expect(canonicalJson({ b: 1, a: { d: [true, null, 'x'], c: undefined } })).toBe(
      '{"a":{"d":[true,null,"x"]},"b":1}',
    );
  });

  it('escapes strings as JSON does', () => {
    expect(canonicalJson('a"b\n')).toBe('"a\\"b\\n"');
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, undefined, () => 1, new Date(0), 1n])(
    'refuses %s',
    (value) => {
      expect(() => canonicalJson(value)).toThrow(TypeError);
    },
  );
});
