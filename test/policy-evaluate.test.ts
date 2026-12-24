// evaluate() past the 20 examples: invalid rule files, hostile names, replies,
// the path check, never_leaves, and the promise that nothing ever throws.

import { describe, expect, it } from 'vitest';

import {
  checkRuleFile,
  evaluate,
  exposedOf,
  type Decision,
  type Evaluation,
  type RuleFile,
} from '../src/policy/index';

const rules = {
  bots: {
    finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true },
    whatsapp: { reads_untrusted: true, holds_sensitive: false, acts_outside: true },
    calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true },
    notes: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
  },
  rules: [
    /* 0 */ { from: 'whatsapp', to: 'calendar', topics: ['scheduling'], decision: 'allow' },
    /* 1 */ { from: 'whatsapp', to: 'finance', decision: 'ask' },
    /* 2 */ { from: 'calendar', to: 'finance', topics: ['spending'], decision: 'allow' },
    /* 3 */ { from: 'calendar', to: 'notes', decision: 'allow' },
    /* 4 */ { from: 'calendar', to: 'notes', topics: ['secrets'], decision: 'block' },
    /* 5 */ { from: 'notes', to: 'calendar', topics: ['count'], answer: 'number', decision: 'allow' },
    /* 6 */ { from: 'notes', to: 'calendar', topics: ['count'], answer: 'yes-no', decision: 'allow' },
  ],
  never_leaves: {
    finance: ['card_number'],
  },
} satisfies RuleFile;

/**
 * The same rule file with whatsapp's route to the calendar held for the owner,
 * so no stranger's words reach the calendar, or notes after it, unseen.
 */
const clean = {
  ...rules,
  rules: rules.rules.map((rule, index) => (index === 0 ? { ...rule, decision: 'ask' as const } : rule)),
} satisfies RuleFile;

const message = (from: string, to: string, topic: string, text: string): Evaluation => ({
  kind: 'message',
  from,
  to,
  topic,
  text,
});
const reply = (from: string, to: string, topic: string, text: string): Evaluation => ({
  ...message(from, to, topic, text),
  kind: 'reply',
});

const CARD = '4111 1111 1111 1111';

describe('policy evaluate: the rule file', () => {
  it('accepts the rule file used here', () => {
    expect(checkRuleFile(rules)).toEqual({ ok: true });
  });

  it.each<[string, unknown, string]>([
    ['not a mapping', 'bots: {}', ''],
    ['nothing at all', undefined, ''],
    ['a list', [], ''],
    ['an unknown field', { ...rules, extra: true }, 'extra'],
    ['a version other than 1', { ...rules, version: 2 }, 'version'],
    ['no bots', { rules: [] }, 'bots'],
    ['bots as a list', { ...rules, bots: [] }, 'bots'],
    ['a bot id with a capital', { ...rules, bots: { Finance: rules.bots.finance } }, 'bots.Finance'],
    ['a bot id that is too long', { bots: { ['a'.repeat(33)]: rules.bots.finance }, rules: [] }, `bots.${'a'.repeat(33)}`],
    ['a risk fact that is not true or false', { bots: { a: { ...rules.bots.finance, holds_sensitive: 'yes' } }, rules: [] }, 'bots.a.holds_sensitive'],
    ['an unknown risk fact', { bots: { a: { ...rules.bots.finance, is_nice: true } }, rules: [] }, 'bots.a.is_nice'],
    ['no rules', { bots: rules.bots }, 'rules'],
    ['rules as a mapping', { bots: rules.bots, rules: {} }, 'rules'],
    ['a rule that is not a mapping', { bots: rules.bots, rules: ['allow'] }, 'rules.0'],
    ['a rule with an unknown field', { bots: rules.bots, rules: [{ ...rules.rules[0], allow_detected: [] }] }, 'rules.0.allow_detected'],
    ['a rule from an unknown bot', { bots: rules.bots, rules: [{ from: 'stranger', to: 'notes', decision: 'allow' }] }, 'rules.0.from'],
    ['a rule to an unknown bot in a list', { bots: rules.bots, rules: [{ from: 'notes', to: ['calendar', 'stranger'], decision: 'allow' }] }, 'rules.0.to.1'],
    ['a rule with an empty list of bots', { bots: rules.bots, rules: [{ from: [], to: 'notes', decision: 'allow' }] }, 'rules.0.from'],
    ['a rule with no decision', { bots: rules.bots, rules: [{ from: 'notes', to: 'calendar' }] }, 'rules.0.decision'],
    ['a rule with an unknown decision', { bots: rules.bots, rules: [{ from: 'notes', to: 'calendar', decision: 'maybe' }] }, 'rules.0.decision'],
    ['topics that are not a list', { bots: rules.bots, rules: [{ from: 'notes', to: 'calendar', topics: 'count', decision: 'allow' }] }, 'rules.0.topics'],
    ['an empty list of topics', { bots: rules.bots, rules: [{ from: 'notes', to: 'calendar', topics: [], decision: 'allow' }] }, 'rules.0.topics'],
    ['a topic with a space', { bots: rules.bots, rules: [{ from: 'notes', to: 'calendar', topics: ['count', 'two words'], decision: 'allow' }] }, 'rules.0.topics.1'],
    ['an unknown answer shape', { bots: rules.bots, rules: [{ from: 'notes', to: 'calendar', answer: 'text', decision: 'allow' }] }, 'rules.0.answer'],
    ['never_leaves for an unknown bot', { ...rules, never_leaves: { stranger: ['card_number'] } }, 'never_leaves.stranger'],
    ['never_leaves that is not a list', { ...rules, never_leaves: { finance: 'card_number' } }, 'never_leaves.finance'],
    ['never_leaves with an unknown kind', { ...rules, never_leaves: { finance: ['card_number', 'home address'] } }, 'never_leaves.finance.1'],
    ['an unknown default', { ...rules, defaults: { unlisted_topic: 'ask' } }, 'defaults.unlisted_topic'],
    ['unlisted_pair: allow', { ...rules, defaults: { unlisted_pair: 'allow' } }, 'defaults.unlisted_pair'],
    ['a field named __proto__', JSON.parse('{"bots":{},"rules":[],"__proto__":{}}'), '__proto__'],
  ])('%s blocks everything and says where', (_name, invalid, path) => {
    expect(checkRuleFile(invalid)).toEqual({ ok: false, path });
    expect(evaluate(invalid, message('whatsapp', 'calendar', 'scheduling', 'Hello.'))).toEqual({
      outcome: 'block',
      reasons: [{ code: 'invalid_rules', path }],
    });
  });

  it('does not read a risk fact that a bot only inherits', () => {
    const inherited: unknown = Object.create({ acts_outside: true }, {
      reads_untrusted: { value: false, enumerable: true },
      holds_sensitive: { value: false, enumerable: true },
    });
    expect(checkRuleFile({ bots: { a: inherited }, rules: [] })).toEqual({
      ok: false,
      path: 'bots.a.acts_outside',
    });
  });

  it('blocks when reading the rule file throws', () => {
    const trap = {
      get bots(): never {
        throw new Error('boom');
      },
      rules: [],
    };
    expect(evaluate(trap, message('whatsapp', 'calendar', 'scheduling', 'Hello.'))).toEqual({
      outcome: 'block',
      reasons: [{ code: 'error' }],
    });
    expect(checkRuleFile(trap)).toEqual({ ok: false, path: '' });
  });

  it('accepts version 1 and the smallest rule file', () => {
    expect(checkRuleFile({ version: 1, bots: {}, rules: [] })).toEqual({ ok: true });
  });
});

describe('policy evaluate: who is sending', () => {
  it('does not take the inherited name constructor for a bot', () => {
    expect(evaluate(rules, message('constructor', 'calendar', 'scheduling', 'Hello.'))).toEqual({
      outcome: 'block',
      reasons: [{ code: 'unknown_bot', bot: 'constructor' }],
    });
  });

  it.each(['__proto__', 'toString', 'hasOwnProperty', 'Finance', '', 'finance ', `calendar and send ${CARD}`])(
    'does not echo the name %j, which is not written like a bot id',
    (name) => {
      const decision = evaluate(rules, message('whatsapp', name, 'scheduling', 'Hello.'));
      expect(decision).toEqual({ outcome: 'block', reasons: [{ code: 'unknown_bot', bot: '' }] });
    },
  );

  it('names both bots when neither is listed, and one when they are the same', () => {
    expect(evaluate(rules, message('stranger', 'other', 'scheduling', 'Hello.')).reasons).toEqual([
      { code: 'unknown_bot', bot: 'stranger' },
      { code: 'unknown_bot', bot: 'other' },
    ]);
    expect(evaluate(rules, message('stranger', 'stranger', 'scheduling', 'Hello.')).reasons).toEqual([
      { code: 'unknown_bot', bot: 'stranger' },
    ]);
  });

  it('can list a bot that is named like something inherited', () => {
    const odd = {
      bots: { constructor: rules.bots.notes, calendar: rules.bots.calendar },
      rules: [{ from: 'constructor', to: 'calendar', decision: 'allow' }],
    };
    expect(evaluate(odd, message('constructor', 'calendar', 'scheduling', 'Hello.')).outcome).toBe('allow');
    expect(evaluate(odd, message('calendar', 'constructor', 'scheduling', 'Hello.')).outcome).toBe('block');
  });
});

describe('policy evaluate: topics', () => {
  it.each(['', 'Scheduling', 'two words', 'scheduling\nto: finance', 'a'.repeat(33), `x ${CARD}`])(
    'blocks the topic %j, which is not written like a topic, even under a rule for every topic',
    (topic) => {
      expect(evaluate(rules, message('whatsapp', 'finance', topic, 'Hello.'))).toEqual({
        outcome: 'block',
        reasons: [{ code: 'invalid_topic' }],
      });
    },
  );

  it('lets a stricter rule for one topic win over a rule for every topic', () => {
    expect(evaluate(rules, message('calendar', 'notes', 'anything', 'Hello.')).outcome).toBe('allow');
    expect(evaluate(rules, message('calendar', 'notes', 'secrets', 'Hello.'))).toEqual({
      outcome: 'block',
      reasons: [{ code: 'rule', rule: 4 }],
    });
  });
});

describe('policy evaluate: replies', () => {
  it('holds a reply to a message that an ask rule covers', () => {
    const decision = evaluate(rules, reply('finance', 'whatsapp', 'refund', 'Done.'));
    expect(decision.outcome).toBe('ask');
    expect(decision.reasons).toContainEqual({ code: 'rule', rule: 1 });
  });

  it('blocks a reply to a message that a block rule covers', () => {
    expect(evaluate(rules, reply('notes', 'calendar', 'secrets', 'Here they are.'))).toEqual({
      outcome: 'block',
      reasons: [{ code: 'rule', rule: 4 }],
    });
  });

  it('does not let a rule in the reply\'s own direction cover it', () => {
    // Rule 5 goes from notes to calendar. A reply from notes answers a message from calendar.
    expect(evaluate(rules, reply('notes', 'calendar', 'count', '4')).reasons).toEqual([
      { code: 'rule', rule: 3 },
    ]);
    expect(evaluate(rules, reply('finance', 'notes', 'spending', 'Hello.'))).toEqual({
      outcome: 'block',
      reasons: [{ code: 'no_rule' }],
    });
  });

  it('needs a reply to fit every answer shape among its rules', () => {
    // Rules 5 and 6 ask for a number and for yes or no at once. Nothing fits both.
    expect(evaluate(rules, reply('calendar', 'notes', 'count', '4'))).toEqual({
      outcome: 'block',
      reasons: [{ code: 'answer_shape', rule: 6 }],
    });
    expect(evaluate(rules, reply('calendar', 'notes', 'count', 'four'))).toEqual({
      outcome: 'block',
      reasons: [
        { code: 'answer_shape', rule: 5 },
        { code: 'answer_shape', rule: 6 },
      ],
    });
  });

  it('delivers a shaped reply in its plain form', () => {
    const shaped = {
      bots: rules.bots,
      rules: [{ from: 'calendar', to: 'finance', topics: ['budget-check'], answer: 'yes-no', decision: 'allow' }],
    };
    expect(evaluate(shaped, reply('finance', 'calendar', 'budget-check', '  YES\n'))).toEqual({
      outcome: 'allow',
      reasons: [{ code: 'rule', rule: 0 }],
      text: 'yes',
    });
  });

  it('does not check the shape of a message, only of a reply', () => {
    expect(evaluate(rules, message('notes', 'calendar', 'count', 'How many are left?')).outcome).toBe('allow');
  });
});

describe('policy evaluate: path check', () => {
  it('says so when an ask rule sits on a route that joins all three risk facts', () => {
    expect(evaluate(rules, message('whatsapp', 'finance', 'refund', 'Refund it.'))).toEqual({
      outcome: 'ask',
      reasons: [{ code: 'rule', rule: 1 }, { code: 'path_check' }],
      text: 'Refund it.',
    });
  });

  it('leaves a route with only two of the three alone', () => {
    expect(evaluate(clean, message('calendar', 'finance', 'spending', 'How much?')).outcome).toBe('allow');
    expect(evaluate(rules, message('whatsapp', 'calendar', 'scheduling', 'Thursday?')).outcome).toBe('allow');
  });

  it('holds a reply on such a route too', () => {
    const risky = {
      bots: rules.bots,
      rules: [{ from: 'finance', to: 'whatsapp', topics: ['receipts'], decision: 'allow' }],
    };
    expect(evaluate(risky, reply('whatsapp', 'finance', 'receipts', 'Got it.')).reasons).toContainEqual({
      code: 'path_check',
    });
  });

  it('finds all three risk facts in a bot that talks to itself', () => {
    const solo = {
      bots: { all: { reads_untrusted: true, holds_sensitive: true, acts_outside: true } },
      rules: [{ from: 'all', to: 'all', decision: 'allow' }],
    };
    expect(evaluate(solo, message('all', 'all', 'notes', 'Hello.')).outcome).toBe('ask');
  });
});

describe("policy evaluate: strangers' words through another bot", () => {
  /** Held, and the owner is told which bot passes the words on to the calendar. */
  const heldBy = (from: string, source = from) => ({
    outcome: 'ask',
    reasons: [
      { code: 'rule', rule: 2 },
      { code: 'path_check' },
      { code: 'passed_on', what: 'strangers_words', source, from, to: 'calendar' },
    ],
  });

  it('counts a bot that an untrusted reader writes to freely as reading untrusted content', () => {
    // whatsapp -> calendar is open, so calendar -> finance joins all three.
    expect(evaluate(rules, message('calendar', 'finance', 'spending', 'How much?'))).toMatchObject(heldBy('whatsapp'));
    expect(exposedOf(rules)).toEqual(
      new Map([
        ['whatsapp', undefined],
        ['calendar', 'whatsapp'],
        ['notes', 'calendar'],
      ]),
    );
  });

  it('follows the words through more than one bot', () => {
    const chain = {
      ...clean,
      rules: [
        ...clean.rules,
        { from: 'whatsapp', to: 'notes', topics: ['news'], decision: 'allow' },
        { from: 'notes', to: 'calendar', topics: ['news'], decision: 'allow' },
      ],
    };
    expect(exposedOf(chain).get('calendar')).toBe('notes');
    expect(evaluate(chain, message('calendar', 'finance', 'spending', 'How much?'))).toMatchObject(heldBy('notes', 'whatsapp'));
  });

  it('follows a free-text reply back to the bot that asked', () => {
    const asked = {
      ...clean,
      rules: [...clean.rules, { from: 'calendar', to: 'whatsapp', topics: ['when'], decision: 'allow' }],
    };
    expect(exposedOf(asked).get('calendar')).toBe('whatsapp');
    expect(evaluate(asked, message('calendar', 'finance', 'spending', 'How much?'))).toMatchObject(heldBy('whatsapp'));
  });

  it.each(['yes-no', 'number', 'time-window'] as const)(
    'does not follow a reply narrowed to %s',
    (answer) => {
      const asked = {
        ...clean,
        rules: [...clean.rules, { from: 'calendar', to: 'whatsapp', topics: ['when'], answer, decision: 'allow' }],
      };
      expect(exposedOf(asked).has('calendar')).toBe(false);
      expect(evaluate(asked, message('calendar', 'finance', 'spending', 'How much?')).outcome).toBe('allow');
    },
  );

  it('does not follow a route the owner approves, or one that is blocked', () => {
    for (const decision of ['ask', 'block'] as const) {
      const file = {
        ...clean,
        rules: clean.rules.map((rule, index) => (index === 0 ? { ...rule, decision } : rule)),
      };
      expect(exposedOf(file).has('calendar')).toBe(false);
    }
  });

  it('does not follow a route the path check already holds', () => {
    // whatsapp -> finance would join all three, so it is held: finance stays clean.
    const held3 = {
      ...clean,
      rules: [...clean.rules, { from: 'whatsapp', to: 'finance', topics: ['bills'], decision: 'allow' }],
    };
    expect(exposedOf(held3).has('finance')).toBe(false);
  });

  it('does not follow a topic a stricter rule closes', () => {
    const closed = {
      ...clean,
      rules: [
        ...clean.rules,
        { from: 'whatsapp', to: 'notes', topics: ['news'], decision: 'allow' },
        { from: 'whatsapp', to: 'notes', topics: ['news'], decision: 'block' },
      ],
    };
    expect(exposedOf(closed).has('notes')).toBe(false);
  });

  it('follows a rule for every topic unless a rule for every topic closes it', () => {
    const open = { ...clean, rules: [...clean.rules, { from: 'whatsapp', to: 'notes', decision: 'allow' }] };
    expect(exposedOf(open).get('notes')).toBe('whatsapp');
    const shut = {
      ...open,
      rules: [...open.rules, { from: 'whatsapp', to: 'notes', topics: ['news'], decision: 'block' }],
    };
    // Other topics are still open.
    expect(exposedOf(shut).get('notes')).toBe('whatsapp');
    const all = { ...open, rules: [...open.rules, { from: 'whatsapp', to: 'notes', decision: 'ask' }] };
    expect(exposedOf(all).has('notes')).toBe(false);
  });

  it('knows no bot for a rule file that is not valid', () => {
    expect(exposedOf({ bots: 'x' }).size).toBe(0);
    expect(exposedOf(null).size).toBe(0);
  });
});

describe('policy evaluate: content', () => {
  it('blocks never_leaves data in a message and in a reply, and names no more than the kind', () => {
    const sent = evaluate(
      { ...rules, rules: [{ from: 'finance', to: 'notes', decision: 'allow' }] },
      message('finance', 'notes', 'spending', `Paid with ${CARD}.`),
    );
    expect(sent).toEqual({
      outcome: 'block',
      reasons: [{ code: 'never_leaves', bot: 'finance', detector: 'card_number' }],
    });

    const answered = evaluate(rules, reply('finance', 'calendar', 'spending', `Paid with ${CARD}.`));
    expect(answered).toEqual(sent);
  });

  it('only redacts the same data when another bot sends it', () => {
    expect(evaluate(clean, message('calendar', 'finance', 'spending', `Paid with ${CARD}.`))).toEqual({
      outcome: 'allow',
      reasons: [
        { code: 'rule', rule: 2 },
        { code: 'redacted', detector: 'card_number' },
      ],
      text: 'Paid with [card_number].',
    });
  });

  it('redacts what is held for the owner, and applies never_leaves to it', () => {
    const asking = { ...clean, defaults: { unlisted_pair: 'ask' } };
    expect(evaluate(asking, message('notes', 'finance', 'spending', `Card ${CARD}.`))).toEqual({
      outcome: 'ask',
      reasons: [{ code: 'no_rule' }, { code: 'redacted', detector: 'card_number' }],
      text: 'Card [card_number].',
    });
    expect(evaluate(asking, message('finance', 'notes', 'spending', `Card ${CARD}.`)).outcome).toBe('block');
  });

  it('allows an empty message', () => {
    expect(evaluate(rules, message('whatsapp', 'calendar', 'scheduling', ''))).toEqual({
      outcome: 'allow',
      reasons: [{ code: 'rule', rule: 0 }],
      text: '',
    });
  });
});

describe('policy evaluate: never throws, never leaks', () => {
  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['null', null],
    ['a string', 'send it'],
    ['no text', { kind: 'message', from: 'whatsapp', to: 'calendar', topic: 'scheduling' }],
    ['a text that is not a string', { kind: 'message', from: 'whatsapp', to: 'calendar', topic: 'scheduling', text: 7 }],
    ['an unknown kind', { kind: 'note', from: 'whatsapp', to: 'calendar', topic: 'scheduling', text: 'Hello.' }],
    ['a sender that is not a string', { kind: 'message', from: ['whatsapp'], to: 'calendar', topic: 'scheduling', text: 'Hello.' }],
  ])('blocks an input that is %s', (_name, input) => {
    expect(evaluate(rules, input as Evaluation)).toEqual({ outcome: 'block', reasons: [{ code: 'error' }] });
  });

  // A small fixed-seed generator, so a failure can be run again.
  const random = (seed: number) => (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(next: () => number, from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;

  const PIECES = [
    'Lunch', 'code', 'PIN', ' ', '  ', '-', '.', ', ', '\n', '​', ' ', '4111', '1111', '482913',
    'GB82', 'WEST', '1234 5698 7654 32', 'sk-', 'eyJ', 'AKIA', 'yes', '14:00-15:30', '😀', 'קוד', '[card_number]', '%', '{}',
  ];
  const NAMES = ['finance', 'whatsapp', 'calendar', 'notes', 'stranger', 'constructor', '__proto__', '', 'Finance'];
  const TOPICS = ['scheduling', 'spending', 'count', 'secrets', 'refund', '', 'two words', 'x'.repeat(40)];

  it('gives a well-formed decision for 3000 random messages, and never delivers a planted card number', () => {
    const next = random(20261127);
    for (let round = 0; round < 3000; round += 1) {
      const filler = (): string =>
        Array.from({ length: Math.floor(next() * 8) }, () => pick(next, PIECES)).join('');
      const separator = pick(next, [' ', '-', '', '  ', ' ', '​']);
      // The words around the card keep the filler's digits away from it.
      const planted = ['4111', '1111', '1111', '1111'].join(separator);
      const text = `${filler()} card ${planted} end ${filler()}`;
      const input: Evaluation = {
        kind: pick(next, ['message', 'reply'] as const),
        from: pick(next, NAMES),
        to: pick(next, NAMES),
        topic: pick(next, TOPICS),
        text,
      };

      let decision: Decision | undefined;
      expect(() => {
        decision = evaluate(rules, input);
      }).not.toThrow();
      if (decision === undefined) throw new Error('no decision');

      expect(['allow', 'ask', 'block']).toContain(decision.outcome);
      expect(decision.reasons.length).toBeGreaterThan(0);
      if (decision.outcome === 'block') {
        expect(decision).not.toHaveProperty('text');
      } else {
        expect(typeof decision.text).toBe('string');
      }
      const where = `round ${String(round)}: ${JSON.stringify(input)}`;
      expect(decision.text ?? '', where).not.toContain(planted);
      expect(JSON.stringify(decision.reasons), where).not.toContain('4111');
    }
  });

  it('blocks, and does not throw, for 500 random things in place of a rule file', () => {
    const next = random(7);
    const VALUES: unknown[] = [undefined, null, 0, 'x', [], {}, true, ['a'], { a: 1 }, 'allow', 'block', rules.bots, rules.rules];
    const KEYS = ['version', 'bots', 'rules', 'never_leaves', 'defaults', 'extra'];
    for (let round = 0; round < 500; round += 1) {
      const file: Record<string, unknown> = {};
      for (const key of KEYS) {
        if (next() < 0.6) file[key] = pick(next, VALUES);
      }
      const decision = evaluate(file, message('stranger', 'calendar', 'scheduling', 'Hello.'));
      expect(decision.outcome).toBe('block');
      expect(decision).not.toHaveProperty('text');
    }
  });
});
