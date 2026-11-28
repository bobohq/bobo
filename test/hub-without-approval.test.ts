// `without_approval` in the hub: the pipeline counts what passed in the last
// 24 hours from its own log, with the real policy deciding. The cap must hold
// when questions arrive together, and a bot must not be able to move it.

import { describe, expect, it } from 'vitest';

import { submit, type Caller, type PipelineDeps, type Submission } from '../src/hub/index';
import { evaluate, type RuleFile } from '../src/policy/index';
import { MemoryStore, verifyLog } from '../src/store/index';

const BOTS = {
  everyday: { reads_untrusted: true, holds_sensitive: false, acts_outside: true },
  money: { reads_untrusted: false, holds_sensitive: true, acts_outside: false },
  notes: { reads_untrusted: false, holds_sensitive: true, acts_outside: false },
};
type BotName = keyof typeof BOTS;

const RULES = {
  bots: BOTS,
  rules: [
    {
      from: 'everyday',
      to: ['money', 'notes'],
      topics: ['budget-check'],
      answer: 'yes-no',
      decision: 'allow',
      without_approval: { per_day: 3 },
    },
  ],
} satisfies RuleFile;

const START = Date.parse('2026-12-01T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;

async function setup() {
  const store = new MemoryStore();
  for (const id of Object.keys(BOTS) as BotName[]) {
    await store.putBot({ id, key_hash: id.padEnd(64, '0'), facts: BOTS[id] });
  }
  const clock = { now: START };
  let count = 0;
  const deps: PipelineDeps = {
    store,
    loadRules: () => RULES,
    evaluate,
    now: () => new Date(clock.now),
    newId: () => {
      count += 1;
      return `msg-${String(count)}`;
    },
    maxTextBytes: 1000,
  };
  return { store, deps, clock };
}

const caller = (id: BotName): Caller => ({ id, facts: BOTS[id] });

type Message = Extract<Submission, { kind: 'message' }>;

const question = (to: BotName = 'money', text = 'Can I afford it?'): Message => ({
  kind: 'message',
  to,
  topic: 'budget-check',
  text,
});

describe('hub without_approval: a question and its answer', () => {
  it('delivers the question and the yes, with nobody asked, and logs why', async () => {
    const { store, deps } = await setup();

    const asked = await submit(deps, caller('everyday'), question());
    expect(asked).toEqual({
      status: 'delivered',
      reasons: ['rule', 'without_approval'],
      message_id: 'msg-1',
    });
    expect(await store.listInbox('money', { limit: 10 })).toHaveLength(1);

    const answered = await submit(deps, caller('money'), {
      kind: 'reply',
      in_reply_to: 'msg-1',
      text: 'Yes',
    });
    expect(answered.status).toBe('delivered');
    const [answer] = await store.listInbox('everyday', { limit: 10 });
    expect(answer?.text).toBe('yes');

    const log = await store.readLog();
    expect(log.map((entry) => entry.event.outcome)).toEqual(['allow', 'allow']);
    expect(log[0]?.event.reasons).toContainEqual({ code: 'without_approval', rule: 0 });
    expect(await verifyLog(log)).toMatchObject({ ok: true });
  });

  it('blocks an answer that carries more than yes or no', async () => {
    const { store, deps } = await setup();
    await submit(deps, caller('everyday'), question());
    const answered = await submit(deps, caller('money'), {
      kind: 'reply',
      in_reply_to: 'msg-1',
      text: 'yes, and the card is 4111 1111 1111 1111',
    });
    expect(answered).toEqual({ status: 'blocked', reasons: ['answer_shape'] });
    expect(await store.listInbox('everyday', { limit: 10 })).toEqual([]);
    expect(JSON.stringify(await store.readLog())).not.toContain('4111');
  });
});

describe('hub without_approval: the daily cap', () => {
  it('holds the question after the cap, and it stays out of the inbox', async () => {
    const { store, deps } = await setup();
    const statuses: string[] = [];
    for (let asked = 0; asked < 5; asked += 1) {
      statuses.push((await submit(deps, caller('everyday'), question())).status);
    }
    expect(statuses).toEqual(['delivered', 'delivered', 'delivered', 'held', 'held']);
    expect(await store.listInbox('money', { limit: 10 })).toHaveLength(3);

    const held = await submit(deps, caller('everyday'), question());
    expect(held.reasons).toEqual(['rule', 'path_check', 'daily_cap']);
  });

  it('holds the cap when many questions arrive at the same moment', async () => {
    const { store, deps } = await setup();
    const receipts = await Promise.all(
      Array.from({ length: 40 }, () => submit(deps, caller('everyday'), question())),
    );
    expect(receipts.filter((receipt) => receipt.status === 'delivered')).toHaveLength(3);
    expect(receipts.filter((receipt) => receipt.status === 'held')).toHaveLength(37);
    expect(await store.listInbox('money', { limit: 100 })).toHaveLength(3);
    expect(await verifyLog(await store.readLog())).toMatchObject({ ok: true });
  });

  it('counts each pair of bots on its own', async () => {
    const { deps } = await setup();
    for (let asked = 0; asked < 3; asked += 1) await submit(deps, caller('everyday'), question());
    expect((await submit(deps, caller('everyday'), question('money'))).status).toBe('held');
    expect((await submit(deps, caller('everyday'), question('notes'))).status).toBe('delivered');
  });

  it('makes room again only when 24 hours have passed', async () => {
    const { deps, clock } = await setup();
    for (let asked = 0; asked < 3; asked += 1) await submit(deps, caller('everyday'), question());

    clock.now = START + 23 * HOUR;
    expect((await submit(deps, caller('everyday'), question())).status).toBe('held');
    clock.now = START + 24 * HOUR;
    expect((await submit(deps, caller('everyday'), question())).status).toBe('delivered');
    // That one counts from its own time, and the three old ones no longer do.
    expect((await submit(deps, caller('everyday'), question())).status).toBe('delivered');
    expect((await submit(deps, caller('everyday'), question())).status).toBe('delivered');
    expect((await submit(deps, caller('everyday'), question())).status).toBe('held');
  });

  it('does not count held or blocked questions, so they cannot use the cap up or free it', async () => {
    const { deps } = await setup();
    // Blocked: a topic no rule lists.
    for (let asked = 0; asked < 5; asked += 1) {
      const receipt = await submit(deps, caller('everyday'), { ...question(), topic: 'gossip' });
      expect(receipt.status).toBe('blocked');
    }
    const statuses: string[] = [];
    for (let asked = 0; asked < 5; asked += 1) {
      statuses.push((await submit(deps, caller('everyday'), question())).status);
    }
    expect(statuses).toEqual(['delivered', 'delivered', 'delivered', 'held', 'held']);
  });

  it('gives a bot no field to set the count with', async () => {
    const { deps } = await setup();
    for (let asked = 0; asked < 3; asked += 1) await submit(deps, caller('everyday'), question());
    const sneaky = { ...question(), passed_without_approval: 0 } as unknown as Submission;
    expect((await submit(deps, caller('everyday'), sneaky)).status).toBe('held');
  });

  it('holds everything when the log cannot be read', async () => {
    const { store, deps } = await setup();
    store.readLog = () => Promise.reject(new Error('disk gone'));
    const receipt = await submit(deps, caller('everyday'), question());
    expect(receipt).toEqual({ status: 'blocked', reasons: ['error'] });
    expect(await store.listInbox('money', { limit: 10 })).toEqual([]);
  });
});
