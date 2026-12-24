// `without_approval` in the hub: the pipeline counts what passed in the last
// 24 hours from its own log, with the real policy deciding. The cap must hold
// when questions arrive together, and a bot must not be able to move it.

import { describe, expect, it } from 'vitest';

import { approvalLinks, linkPair, listWaiting, takeAnswer } from '../src/hub/approvals';
import { CLOCK_SLACK_MS, countPassed, passedWithoutApproval } from '../src/hub/cap';
import { submit, type Caller, type PipelineDeps, type Submission } from '../src/hub/index';
import { evaluate, type RuleFile } from '../src/policy/index';
import { MemoryStore, verifyLog, type DecisionEvent, type LogEntry } from '../src/store/index';
import { pipelineOnly } from './helpers/log';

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
    holdMs: 24 * 60 * 60 * 1000,
  };
  return { store, deps, clock };
}

const caller = (id: BotName): Caller => ({ id, facts: BOTS[id] });

type Message = Extract<Submission, { kind: 'message' }>;

let asks = 0;

/** A question with words of its own: the same one twice within minutes is one message. */
const question = (to: BotName = 'money', text = `Can I afford it? (${String((asks += 1))})`): Message => ({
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

    const log = pipelineOnly(await store.readLog());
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
    expect(JSON.stringify(pipelineOnly(await store.readLog()))).not.toContain('4111');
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
      // 25: under a bot's rate limit of 30 a minute, which is not what this tests.
      Array.from({ length: 25 }, () => submit(deps, caller('everyday'), question())),
    );
    expect(receipts.filter((receipt) => receipt.status === 'delivered')).toHaveLength(3);
    // The most that may wait for the owner, and the two for which there was no place.
    expect(receipts.filter((receipt) => receipt.status === 'held')).toHaveLength(20);
    expect(receipts.filter((receipt) => receipt.reasons.includes('too_many_waiting'))).toHaveLength(2);
    expect(await store.listInbox('money', { limit: 100 })).toHaveLength(3);
    expect(await verifyLog(pipelineOnly(await store.readLog()))).toMatchObject({ ok: true });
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
    store.readLogBackward = () => Promise.reject(new Error('disk gone'));
    const receipt = await submit(deps, caller('everyday'), question());
    expect(receipt).toEqual({ status: 'blocked', reasons: ['error'] });
    expect(await store.listInbox('money', { limit: 10 })).toEqual([]);
  });
});

describe('hub without_approval: questions from before the rule', () => {
  /** The same team, when everyday read no strangers and its rule had no cap. */
  const BEFORE = {
    bots: { ...BOTS, everyday: { ...BOTS.everyday, reads_untrusted: false } },
    rules: [{ from: 'everyday', to: ['money', 'notes'], topics: ['budget-check'], answer: 'yes-no', decision: 'allow' }],
  } satisfies RuleFile;
  const yes = (in_reply_to: string): Submission => ({ kind: 'reply', in_reply_to, text: 'yes' });

  it('holds the answers to questions that passed freely, so they do not get past the cap', async () => {
    const { store, deps } = await setup();
    let rules: RuleFile = BEFORE;
    deps.loadRules = () => rules;
    const old: string[] = [];
    for (let asked = 0; asked < 8; asked += 1) {
      const receipt = await submit(deps, caller('everyday'), question());
      expect(receipt).toMatchObject({ status: 'delivered', reasons: ['rule'] });
      old.push(receipt.message_id ?? '');
    }

    rules = RULES;
    for (const id of old) {
      expect(await submit(deps, caller('money'), yes(id))).toMatchObject({ status: 'held', reasons: ['rule', 'path_check'] });
    }
    expect(await store.listInbox('everyday', { limit: 10 })).toEqual([]);

    // A question that is counted under the new rule gets its answer, as always.
    const counted = await submit(deps, caller('everyday'), question());
    expect((await submit(deps, caller('money'), yes(counted.message_id ?? ''))).status).toBe('delivered');
  });

  it('holds the answer when the log does not say how its question passed', async () => {
    const { store, deps } = await setup();
    const asked = await submit(deps, caller('everyday'), question());
    store.readLogBackward = () => Promise.resolve([]);
    expect((await submit(deps, caller('money'), yes(asked.message_id ?? ''))).status).toBe('held');
  });
});

describe('hub without_approval: how much of the log is read', () => {
  /** A question from everyday to money that passed without approval at `at`. */
  const passedAt = (at: number): DecisionEvent => ({
    type: 'decision',
    at: new Date(at).toISOString(),
    kind: 'message',
    from: 'everyday',
    to: 'money',
    topic: 'budget-check',
    outcome: 'allow',
    reasons: [
      { code: 'rule', rule: 0 },
      { code: 'without_approval', rule: 0 },
    ],
  });

  it('reads back from the newest entry and stops a day and an hour back, however long the log', async () => {
    const { store, deps } = await setup();
    // A month of earlier questions, all long out of the window.
    for (let n = 0; n < 2000; n += 1) await store.appendLog(passedAt(START - 30 * 24 * HOUR + n * 60_000));
    let read = 0;
    const readLogBackward = store.readLogBackward.bind(store);
    store.readLogBackward = async (page) => {
      const entries = await readLogBackward(page);
      read += entries.length;
      return entries;
    };
    store.readLog = () => Promise.reject(new Error('the whole log is not read'));

    const statuses: string[] = [];
    for (let asked = 0; asked < 4; asked += 1) {
      statuses.push((await submit(deps, caller('everyday'), question())).status);
    }
    expect(statuses).toEqual(['delivered', 'delivered', 'delivered', 'held']);
    // Each count read one page: the new entries and the first old one.
    expect(read).toBeLessThanOrEqual(4 * 200);
  });

  it('counts a pass that sits behind a newer entry, within the hour of slack', async () => {
    const store = new MemoryStore();
    const since = START - 24 * HOUR;
    // Written out of time order, as two requests that overlap can be.
    await store.appendLog(passedAt(START));
    await store.appendLog(passedAt(since - CLOCK_SLACK_MS / 2));
    await store.appendLog(passedAt(since + 1));
    await store.appendLog(passedAt(START + HOUR));
    expect(await countPassed(store, 'everyday', 'money', since)).toBe(3);
    expect(await countPassed(store, 'everyday', 'notes', since)).toBe(0);
  });

  it('counts the same as reading the whole log, page after page', async () => {
    const store = new MemoryStore();
    const since = START - 24 * HOUR;
    // 450 entries over the last 30 hours: more than two pages, some of them out of the window.
    for (let n = 0; n < 450; n += 1) await store.appendLog(passedAt(START - 30 * HOUR + n * 4 * 60_000));
    const whole = passedWithoutApproval(await store.readLog(), 'everyday', 'money', since);
    expect(whole).toBeGreaterThan(300);
    expect(await countPassed(store, 'everyday', 'money', since)).toBe(whole);
  });

  it('does not stop at an entry whose time cannot be read, and counts it', async () => {
    const store = new MemoryStore();
    const since = START - 24 * HOUR;
    await store.appendLog(passedAt(START));
    await store.appendLog({ ...passedAt(START), at: 'not a time' });
    await store.appendLog(passedAt(START));
    expect(await countPassed(store, 'everyday', 'money', since)).toBe(3);
  });

  it('fails, rather than loops, when the store does not move back', async () => {
    const store = new MemoryStore();
    for (let n = 0; n < 3; n += 1) await store.appendLog(passedAt(START));
    const stuck = await store.readLogBackward({ limit: 1 });
    store.readLogBackward = () => Promise.resolve(stuck);
    await expect(countPassed(store, 'everyday', 'money', START - 24 * HOUR)).rejects.toThrow();
  });
});

describe('hub without_approval: a question the owner allowed', () => {
  const SECRET = 'approval-secret-0123456789abcdef-0123456789';

  /** Answers the one waiting message through its allow link, as the owner would. */
  async function ownerAllows(store: MemoryStore, now: number): Promise<void> {
    const links = approvalLinks(SECRET);
    const [waiting] = await listWaiting(store, now);
    if (links === undefined || waiting === undefined) throw new Error('nothing to allow');
    const pair = await linkPair(links, waiting, now, 60_000);
    const answer = await takeAnswer(
      { store, now: () => new Date(now), links },
      pair.allow_path.replace('/approvals/', ''),
    );
    expect(answer.status).toBe(200);
  }

  it('does not count toward per_day: it passed with the owner, not without', async () => {
    const { store, deps, clock } = await setup();
    for (let asked = 0; asked < 3; asked += 1) await submit(deps, caller('everyday'), question());

    // The fourth is held, and the owner lets it through an hour later.
    clock.now = START + HOUR;
    const fourth = await submit(deps, caller('everyday'), question());
    expect(fourth).toMatchObject({ status: 'held', reasons: ['rule', 'path_check', 'daily_cap'] });
    await ownerAllows(store, clock.now);
    expect(await store.listInbox('money', { limit: 10 })).toHaveLength(4);
    // The owner saw that question, so its yes or no comes back like the others.
    const reply: Submission = { kind: 'reply', in_reply_to: fourth.message_id ?? '', text: 'yes' };
    expect((await submit(deps, caller('money'), reply)).status).toBe('delivered');

    const log = pipelineOnly(await store.readLog());
    expect(log.at(-2)?.event).toMatchObject({
      type: 'approval',
      outcome: 'allow',
      reasons: [{ code: 'owner_allowed' }],
    });
    // Four reached the money bot. Three passed without approval.
    expect(passedWithoutApproval(log, 'everyday', 'money', START - 1)).toBe(3);
    expect(await verifyLog(log)).toMatchObject({ ok: true });

    // The cap is neither used up further nor reset by the owner's answer.
    clock.now = START + 2 * HOUR;
    expect((await submit(deps, caller('everyday'), question())).status).toBe('held');

    // A day after the first three, three pass again. Had the owner's allow
    // counted as a fourth, at one hour past the start, only two would.
    clock.now = START + 24 * HOUR;
    const statuses: string[] = [];
    for (let asked = 0; asked < 4; asked += 1) {
      statuses.push((await submit(deps, caller('everyday'), question())).status);
    }
    expect(statuses).toEqual(['delivered', 'delivered', 'delivered', 'held']);
  });

  it('is not counted even if its log entry were to name without_approval', () => {
    const entry = (event: LogEntry['event']): LogEntry => ({ seq: 1, prev: '', hash: '', event });
    const route = {
      at: '2026-12-01T10:00:00.000Z',
      kind: 'message',
      from: 'everyday',
      to: 'money',
      topic: 'budget-check',
      outcome: 'allow',
      reasons: [{ code: 'without_approval', rule: 0 }],
      message_id: 'm1',
    } as const;
    const log = [
      entry({ type: 'decision', ...route, reasons: [...route.reasons] }),
      entry({ type: 'approval', ...route, reasons: [...route.reasons] }),
    ];
    expect(passedWithoutApproval(log, 'everyday', 'money', START - 1)).toBe(1);
  });
});
