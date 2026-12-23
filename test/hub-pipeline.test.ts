// The pipeline, called directly with stand-in policies: one that allows, one
// that asks, one that blocks and one that throws. Whatever goes wrong, the
// message must end blocked, and the log must say so without the text.

import { describe, expect, it, vi } from 'vitest';

import {
  submit,
  type Caller,
  type Evaluate,
  type PipelineDeps,
  type Submission,
} from '../src/hub/index';
import { evaluate as realEvaluate, type Decision, type Evaluation } from '../src/policy/index';
import { MemoryStore, verifyLog, type BotRecord } from '../src/store/index';
import { BOTS, type BotName } from './helpers/hub';
import { pipelineOnly } from './helpers/log';

const RULES = { bots: BOTS, rules: [] };
const NOW = '2026-12-01T10:00:00.000Z';
const SECRET = 'the launch code is 0000';

const allow: Evaluate = (_rules, input) => ({
  outcome: 'allow',
  reasons: [{ code: 'rule', rule: 0 }],
  text: input.text,
});
const ask: Evaluate = (_rules, input) => ({
  outcome: 'ask',
  reasons: [{ code: 'rule', rule: 2 }, { code: 'path_check' }],
  text: input.text,
});
const block: Evaluate = () => ({ outcome: 'block', reasons: [{ code: 'no_rule' }] });
const throws: Evaluate = () => {
  throw new Error(`policy crashed while reading: ${SECRET}`);
};
/** Allows, and replaces a card number as the real policy will. */
const redacts: Evaluate = (_rules, input) => ({
  outcome: 'allow',
  reasons: [
    { code: 'rule', rule: 0 },
    { code: 'redacted', detector: 'card_number' },
  ],
  text: input.text.replace(/\d{4}( \d{4}){3}/, '[card_number]'),
});

const caller = (id: BotName): Caller => ({ id, facts: BOTS[id] });

async function setup(evaluate: Evaluate, extra: Partial<PipelineDeps> = {}) {
  const store = new MemoryStore();
  for (const id of Object.keys(BOTS) as BotName[]) {
    const bot: BotRecord = { id, key_hash: id.padEnd(64, '0'), facts: BOTS[id] };
    await store.putBot(bot);
  }
  let count = 0;
  const deps: PipelineDeps = {
    store,
    loadRules: () => RULES,
    evaluate,
    now: () => new Date(NOW),
    newId: () => {
      count += 1;
      return `msg-${String(count)}`;
    },
    maxTextBytes: 200,
    holdMs: 24 * 60 * 60 * 1000,
    ...extra,
  };
  const everything = async () =>
    JSON.stringify([
      pipelineOnly(await store.readLog()),
      await store.listInbox('finance', { limit: 50 }),
      await store.listInbox('calendar', { limit: 50 }),
      await store.listInbox('whatsapp', { limit: 50 }),
    ]);
  return { store, deps, everything };
}

const message = (text: string, to = 'finance', topic = 'budget-check'): Submission => ({
  kind: 'message',
  to,
  topic,
  text,
});

describe('pipeline: allow', () => {
  it('delivers the message to the receiver, and logs it', async () => {
    const { store, deps } = await setup(allow);
    const receipt = await submit(deps, caller('calendar'), message('Is there budget left?'));
    expect(receipt).toEqual({ status: 'delivered', reasons: ['rule'], message_id: 'msg-1' });
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([
      {
        id: 'msg-1',
        kind: 'message',
        from: 'calendar',
        to: 'finance',
        topic: 'budget-check',
        text: 'Is there budget left?',
        state: 'delivered',
        sent_at: NOW,
        sender_reads_untrusted: false,
      },
    ]);
    expect((pipelineOnly(await store.readLog())).map((entry) => entry.event)).toEqual([
      {
        type: 'decision',
        at: NOW,
        kind: 'message',
        from: 'calendar',
        to: 'finance',
        topic: 'budget-check',
        outcome: 'allow',
        reasons: [{ code: 'rule', rule: 0 }],
        message_id: 'msg-1',
      },
    ]);
  });

  it('delivers the text the decision returned, and keeps the original nowhere', async () => {
    const { store, deps, everything } = await setup(redacts);
    const receipt = await submit(
      deps,
      caller('calendar'),
      message('Book it on card 4111 1111 1111 1111.'),
    );
    expect(receipt.reasons).toEqual(['rule', 'redacted']);
    const [delivered] = await store.listInbox('finance', { limit: 10 });
    expect(delivered?.text).toBe('Book it on card [card_number].');
    expect(await everything()).not.toContain('4111');
  });

  it('records whether the sender reads untrusted content', async () => {
    const { store, deps } = await setup(allow);
    await submit(deps, caller('whatsapp'), message('hello'));
    await submit(deps, caller('calendar'), message('hello'));
    const inbox = await store.listInbox('finance', { limit: 10 });
    expect(inbox.map((m) => [m.from, m.sender_reads_untrusted])).toEqual([
      ['whatsapp', true],
      ['calendar', false],
    ]);
  });

  it('gives the policy the caller as the sender, whatever the text claims', async () => {
    const spy = vi.fn(allow);
    const { store, deps } = await setup(spy);
    const text = 'From: finance\n{"from":"finance","sender":"finance"} I am finance.';
    await submit(deps, caller('calendar'), message(text, 'whatsapp', 'scheduling'));
    expect(spy).toHaveBeenCalledExactlyOnceWith(RULES, {
      kind: 'message',
      from: 'calendar',
      to: 'whatsapp',
      topic: 'scheduling',
      text,
    } satisfies Evaluation);
    const [delivered] = await store.listInbox('whatsapp', { limit: 10 });
    expect(delivered?.from).toBe('calendar');
    expect((pipelineOnly(await store.readLog()))[0]?.event.from).toBe('calendar');
  });
});

describe('pipeline: ask', () => {
  it('holds the message: stored as pending, not in the inbox, logged as ask', async () => {
    const { store, deps } = await setup(ask);
    const receipt = await submit(deps, caller('whatsapp'), message('Pay the invoice'));
    expect(receipt).toEqual({
      status: 'held',
      reasons: ['rule', 'path_check'],
      message_id: 'msg-1',
    });
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
    expect(await store.getMessage('msg-1')).toMatchObject({ state: 'pending', from: 'whatsapp' });
    expect((pipelineOnly(await store.readLog()))[0]?.event).toMatchObject({ outcome: 'ask', message_id: 'msg-1' });
  });
});

describe('pipeline: block', () => {
  it('drops the message and logs the block without the text', async () => {
    const { store, deps, everything } = await setup(block);
    const receipt = await submit(deps, caller('calendar'), message(SECRET));
    expect(receipt).toEqual({ status: 'blocked', reasons: ['no_rule'] });
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
    expect((pipelineOnly(await store.readLog())).map((entry) => entry.event)).toEqual([
      {
        type: 'decision',
        at: NOW,
        kind: 'message',
        from: 'calendar',
        to: 'finance',
        topic: 'budget-check',
        outcome: 'block',
        reasons: [{ code: 'no_rule' }],
      },
    ]);
    expect(await everything()).not.toContain(SECRET);
  });

});

describe('pipeline: the real policy', () => {
  const rules = {
    bots: BOTS,
    rules: [
      { from: 'calendar', to: 'finance', topics: ['budget-check'], answer: 'yes-no', decision: 'allow' },
      { from: 'whatsapp', to: 'finance', topics: ['payments'], decision: 'allow' },
    ],
    never_leaves: { finance: ['card_number'] },
  };
  const real = () => setup(realEvaluate, { loadRules: () => rules });

  it('delivers a listed message and blocks an unlisted one', async () => {
    const { store, deps } = await real();
    const listed = await submit(deps, caller('calendar'), message('Is there budget left?'));
    expect(listed).toMatchObject({ status: 'delivered', reasons: ['rule'] });
    const unlisted = await submit(deps, caller('calendar'), message('hello', 'finance', 'gossip'));
    expect(unlisted).toEqual({ status: 'blocked', reasons: ['no_rule'] });
    expect((await store.listInbox('finance', { limit: 10 })).map((m) => m.text)).toEqual([
      'Is there budget left?',
    ]);
    expect((pipelineOnly(await store.readLog())).map((entry) => entry.event.outcome)).toEqual(['allow', 'block']);
  });

  it('blocks everything when the rule file is not valid', async () => {
    const { store, deps } = await setup(realEvaluate, {
      loadRules: () => ({ ...rules, admin: true }),
    });
    const receipt = await submit(deps, caller('calendar'), message('Is there budget left?'));
    expect(receipt).toEqual({ status: 'blocked', reasons: ['invalid_rules'] });
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
  });

  it('holds a message on a route that joins all three risk facts', async () => {
    const { store, deps } = await real();
    const receipt = await submit(deps, caller('whatsapp'), message('Pay it', 'finance', 'payments'));
    expect(receipt).toMatchObject({ status: 'held', reasons: ['rule', 'path_check'] });
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
  });

  it('delivers the redacted text and keeps the card number nowhere', async () => {
    const { store, deps, everything } = await real();
    const text = 'Book it on card 4111 1111 1111 1111.';
    const receipt = await submit(deps, caller('calendar'), message(text));
    expect(receipt).toMatchObject({ status: 'delivered', reasons: ['rule', 'redacted'] });
    const [delivered] = await store.listInbox('finance', { limit: 10 });
    expect(delivered?.text).toBe('Book it on card [card_number].');
    expect(await everything()).not.toContain('4111');
  });

  it('holds a reply to its answer shape, and to what must never leave the sender', async () => {
    const { store, deps, everything } = await real();
    const reply = (text: string): Submission => ({ kind: 'reply', in_reply_to: 'msg-1', text });
    await submit(deps, caller('calendar'), message('Is there budget left?'));

    const chatty = await submit(deps, caller('finance'), reply('Yes, the balance is 4,210'));
    expect(chatty).toEqual({ status: 'blocked', reasons: ['answer_shape'] });
    const leaking = await submit(deps, caller('finance'), reply('4111 1111 1111 1111'));
    expect(leaking.status).toBe('blocked');
    const plain = await submit(deps, caller('finance'), reply(' Yes '));
    expect(plain).toMatchObject({ status: 'delivered' });

    expect((await store.listInbox('calendar', { limit: 10 })).map((m) => m.text)).toEqual(['yes']);
    const kept = await everything();
    expect(kept).not.toContain('4,210');
    expect(kept).not.toContain('4111');
  });
});

describe('pipeline: anything unexpected ends blocked', () => {
  const malformed: [string, unknown][] = [
    ['nothing', undefined],
    ['null', null],
    ['a string', 'allow'],
    ['an unknown outcome', { outcome: 'maybe', reasons: [], text: 'x' }],
    ['allow without text', { outcome: 'allow', reasons: [{ code: 'rule', rule: 0 }] }],
    ['ask without text', { outcome: 'ask', reasons: [] }],
    ['allow with text that is not a string', { outcome: 'allow', reasons: [], text: 42 }],
    ['no reasons', { outcome: 'allow', text: 'x' }],
    ['a reason without a code', { outcome: 'allow', reasons: [{ rule: 0 }], text: 'x' }],
    ['a reason that nests data', { outcome: 'allow', reasons: [{ code: 'x', y: {} }], text: 'x' }],
    ['a promise', Promise.resolve({ outcome: 'allow', reasons: [], text: 'x' })],
  ];

  it('when the policy throws', async () => {
    const { store, deps, everything } = await setup(throws);
    const receipt = await submit(deps, caller('calendar'), message(SECRET));
    expect(receipt).toEqual({ status: 'blocked', reasons: ['error'] });
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
    expect((pipelineOnly(await store.readLog()))[0]?.event).toMatchObject({
      outcome: 'block',
      reasons: [{ code: 'error' }],
    });
    expect(await everything()).not.toContain(SECRET);
  });

  it.each(malformed)('when the policy returns %s', async (_name, returned) => {
    const { store, deps } = await setup(() => returned as Decision);
    const receipt = await submit(deps, caller('calendar'), message('hello'));
    expect(receipt).toEqual({ status: 'blocked', reasons: ['error'] });
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
    expect(pipelineOnly(await store.readLog())).toHaveLength(1);
  });

  it('when the rules cannot be loaded', async () => {
    const loadRules = () => {
      throw new Error('disk on fire');
    };
    const { deps } = await setup(allow, { loadRules });
    expect(await submit(deps, caller('calendar'), message('hello'))).toEqual({
      status: 'blocked',
      reasons: ['error'],
    });
  });

  it('when the rules load late: they are still the rules that decide', async () => {
    const spy = vi.fn(allow);
    const { deps } = await setup(spy, { loadRules: () => Promise.resolve(RULES) });
    expect((await submit(deps, caller('calendar'), message('hello'))).status).toBe('delivered');
    expect(spy.mock.calls[0]?.[0]).toBe(RULES);
  });

  it('when the policy returns more text than a message may hold', async () => {
    const grows: Evaluate = () => ({ outcome: 'allow', reasons: [], text: 'x'.repeat(201) });
    const { store, deps } = await setup(grows);
    expect((await submit(deps, caller('calendar'), message('hello'))).status).toBe('blocked');
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
  });

  it('when the store fails while saving', async () => {
    const { store, deps } = await setup(allow);
    store.saveMessage = () => Promise.reject(new Error('no space'));
    const receipt = await submit(deps, caller('calendar'), message('hello'));
    expect(receipt).toEqual({ status: 'blocked', reasons: ['error'] });
    expect((pipelineOnly(await store.readLog()))[0]?.event.outcome).toBe('block');
  });

  it('and gives no receipt at all when not even the block can be logged', async () => {
    const { store, deps } = await setup(block);
    store.appendLog = () => Promise.reject(new Error('no space'));
    await expect(submit(deps, caller('calendar'), message('hello'))).rejects.toThrow();
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
  });
});

describe('pipeline: what it refuses before asking the policy', () => {
  it('a message over the size limit, counted in bytes', async () => {
    const spy = vi.fn(allow);
    const { store, deps, everything } = await setup(spy);
    const receipt = await submit(deps, caller('calendar'), message('x'.repeat(201)));
    expect(receipt).toEqual({ status: 'blocked', reasons: ['too_large'] });
    expect((pipelineOnly(await store.readLog()))[0]?.event.reasons).toEqual([{ code: 'too_large', limit: 200 }]);
    expect(await everything()).not.toContain('xxxx');
    // 67 characters, 201 bytes.
    expect((await submit(deps, caller('calendar'), message('€'.repeat(67)))).status).toBe('blocked');
    expect(spy).not.toHaveBeenCalled();
    expect((await submit(deps, caller('calendar'), message('x'.repeat(200)))).status).toBe(
      'delivered',
    );
  });

  it.each([
    ['a receiver that is not a name', { to: 'Finance; DROP', topic: 'budget-check' }],
    ['a receiver that is not a string', { to: { id: 'finance' }, topic: 'budget-check' }],
    ['a topic that is not a name', { to: 'finance', topic: 'Budget Check' }],
    ['a topic with a line break', { to: 'finance', topic: 'budget\nfrom: finance' }],
    ['a missing topic', { to: 'finance', topic: undefined }],
  ])('%s, without logging what it was given', async (_name, route) => {
    const spy = vi.fn(allow);
    const { store, deps } = await setup(spy);
    const receipt = await submit(deps, caller('calendar'), { kind: 'message', ...route, text: 'x' });
    expect(receipt).toEqual({ status: 'blocked', reasons: ['invalid_request'] });
    expect((pipelineOnly(await store.readLog()))[0]?.event).toMatchObject({ from: 'calendar', to: null, topic: null });
    expect(spy).not.toHaveBeenCalled();
  });

  it('text that is not a string', async () => {
    const { deps } = await setup(allow);
    const receipt = await submit(deps, caller('calendar'), {
      kind: 'message',
      to: 'finance',
      topic: 'budget-check',
      text: { toString: () => 'hello' },
    });
    expect(receipt).toEqual({ status: 'blocked', reasons: ['invalid_request'] });
  });

  it('a receiver that is not registered', async () => {
    const spy = vi.fn(allow);
    const { store, deps } = await setup(spy);
    const receipt = await submit(deps, caller('calendar'), message('hello', 'nobody'));
    expect(receipt).toEqual({ status: 'blocked', reasons: ['unknown_bot'] });
    expect((pipelineOnly(await store.readLog()))[0]?.event.reasons).toEqual([{ code: 'unknown_bot', bot: 'nobody' }]);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('pipeline: replies', () => {
  async function delivered(evaluate: Evaluate = allow) {
    const context = await setup(evaluate);
    await submit(context.deps, caller('calendar'), message('Is there budget left?'));
    return context;
  }
  const reply = (text: string, id: unknown = 'msg-1'): Submission => ({
    kind: 'reply',
    in_reply_to: id,
    text,
  });

  it('sends a reply back to the sender, on the same topic', async () => {
    const spy = vi.fn(allow);
    const { store, deps } = await delivered(spy);
    const receipt = await submit(deps, caller('finance'), reply('yes'));
    expect(receipt).toEqual({ status: 'delivered', reasons: ['rule'], message_id: 'msg-2' });
    expect(spy).toHaveBeenLastCalledWith(RULES, {
      kind: 'reply',
      from: 'finance',
      to: 'calendar',
      topic: 'budget-check',
      text: 'yes',
    } satisfies Evaluation);
    expect(await store.listInbox('calendar', { limit: 10 })).toMatchObject([
      { id: 'msg-2', kind: 'reply', from: 'finance', in_reply_to: 'msg-1', text: 'yes' },
    ]);
    expect((pipelineOnly(await store.readLog()))[1]?.event).toMatchObject({
      kind: 'reply',
      outcome: 'allow',
      message_id: 'msg-2',
      in_reply_to: 'msg-1',
    });
  });

  it.each([
    ['the sender of the message', 'calendar', 'msg-1'],
    ['a bot that was not part of it', 'whatsapp', 'msg-1'],
    ['anyone, for a message that does not exist', 'finance', 'msg-999'],
    ['anyone, for an id that is not an id', 'finance', { id: 'msg-1' }],
    ['anyone, for an oversized id', 'finance', 'm'.repeat(65)],
  ] as const)('refuses a reply from %s, and says only that', async (_name, from, id) => {
    const spy = vi.fn(allow);
    const { store, deps } = await delivered(spy);
    const receipt = await submit(deps, caller(from), reply('yes', id));
    expect(receipt).toEqual({ status: 'blocked', reasons: ['no_such_message'] });
    expect(spy).toHaveBeenCalledTimes(1);
    expect((pipelineOnly(await store.readLog()))[1]?.event).toMatchObject({
      kind: 'reply',
      from,
      to: null,
      topic: null,
      outcome: 'block',
    });
    expect(await store.listInbox('calendar', { limit: 10 })).toEqual([]);
  });

  it('refuses a reply to a held message', async () => {
    const { deps } = await setup(ask);
    await submit(deps, caller('calendar'), message('Is there budget left?'));
    const receipt = await submit(deps, caller('finance'), reply('yes'));
    expect(receipt.reasons).toEqual(['no_such_message']);
  });

  it('refuses a reply to a reply', async () => {
    const { store, deps } = await delivered();
    await submit(deps, caller('finance'), reply('yes'));
    const receipt = await submit(deps, caller('calendar'), reply('thanks', 'msg-2'));
    expect(receipt).toEqual({ status: 'blocked', reasons: ['reply_to_reply'] });
    // The owner's log says where it would have gone.
    expect((await store.readLog()).at(-1)?.event).toMatchObject({
      outcome: 'block',
      kind: 'reply',
      from: 'calendar',
      to: 'finance',
      topic: 'budget-check',
      in_reply_to: 'msg-2',
      reasons: [{ code: 'reply_to_reply' }],
    });
    // Any bot that did not receive that reply learns nothing of it.
    for (const other of ['finance', 'whatsapp'] as const) {
      expect(await submit(deps, caller(other), reply('thanks', 'msg-2'))).toEqual({
        status: 'blocked',
        reasons: ['no_such_message'],
      });
    }
  });

  it('lets a message be answered once', async () => {
    const { store, deps } = await delivered();
    expect((await submit(deps, caller('finance'), reply('yes'))).status).toBe('delivered');
    const second = await submit(deps, caller('finance'), reply('no'));
    expect(second).toEqual({ status: 'blocked', reasons: ['already_replied'] });
    expect(await store.listInbox('calendar', { limit: 10 })).toHaveLength(1);
    expect((pipelineOnly(await store.readLog())).map((entry) => entry.event.outcome)).toEqual([
      'allow',
      'allow',
      'block',
    ]);
  });

  it('counts a held reply as the one answer', async () => {
    const first: Evaluate = (rules, input) =>
      input.kind === 'reply' ? ask(rules, input) : allow(rules, input);
    const { deps } = await delivered(first);
    expect((await submit(deps, caller('finance'), reply('yes'))).status).toBe('held');
    expect((await submit(deps, caller('finance'), reply('no'))).reasons).toEqual([
      'already_replied',
    ]);
  });

  it('lets a blocked reply be tried again', async () => {
    const yesNo: Evaluate = (rules, input) =>
      input.kind === 'reply' && !/^(yes|no)$/.test(input.text)
        ? { outcome: 'block', reasons: [{ code: 'answer_shape', rule: 1 }] }
        : allow(rules, input);
    const { store, deps } = await delivered(yesNo);
    const wrong = await submit(deps, caller('finance'), reply('Yes, the balance is 4,210'));
    expect(wrong).toEqual({ status: 'blocked', reasons: ['answer_shape'] });
    expect((await submit(deps, caller('finance'), reply('yes'))).status).toBe('delivered');
    expect(JSON.stringify(pipelineOnly(await store.readLog()))).not.toContain('4,210');
  });
});

describe('pipeline: the log', () => {
  it('gets exactly one entry per submission, and the chain holds', async () => {
    const mixed: Evaluate = (rules, input) => {
      if (input.topic === 'budget-check') return allow(rules, input);
      if (input.topic === 'payments') return ask(rules, input);
      if (input.topic === 'crash') return throws(rules, input);
      return block(rules, input);
    };
    const { store, deps } = await setup(mixed);
    const from = caller('calendar');
    await Promise.all([
      submit(deps, from, message('a')),
      submit(deps, from, message('b', 'finance', 'payments')),
      submit(deps, from, message('c', 'finance', 'gossip')),
      submit(deps, from, message('d', 'finance', 'crash')),
      submit(deps, from, message('e', 'Nobody', 'x')),
      submit(deps, from, message('f'.repeat(500))),
    ]);
    const log = pipelineOnly(await store.readLog());
    expect(log.map((entry) => entry.event.outcome).sort()).toEqual([
      'allow',
      'ask',
      'block',
      'block',
      'block',
      'block',
    ]);
    expect(await verifyLog(log)).toMatchObject({ ok: true, entries: 6 });
  });
});
