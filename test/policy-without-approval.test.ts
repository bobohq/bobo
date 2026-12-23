// `without_approval`: the one way past the path check. These tests hold it to
// the narrow case it was made for, and show every wider use being refused.

import { describe, expect, it } from 'vitest';

import {
  checkRuleFile,
  evaluate,
  type Evaluation,
  type Rule,
  type RuleFile,
} from '../src/policy/index';

/** The bot you talk to: it reads what strangers write and acts for you. */
const everyday = { reads_untrusted: true, holds_sensitive: false, acts_outside: true };
/** The bot you trust with money: it holds secrets and cannot act outside. */
const money = { reads_untrusted: false, holds_sensitive: true, acts_outside: false };

const RULE = {
  from: 'everyday',
  to: 'money',
  topics: ['budget-check'],
  answer: 'yes-no',
  decision: 'allow',
  without_approval: { per_day: 3 },
} satisfies Rule;

const rules = {
  bots: { everyday, money },
  rules: [RULE],
  never_leaves: { money: ['card_number', 'bank_account'] },
} satisfies RuleFile;

/** The same rule file, with one field of its rule left out. */
const without = (field: string) => ({
  ...rules,
  rules: [Object.fromEntries(Object.entries(RULE).filter(([name]) => name !== field))],
});

const question = (passed?: number): Evaluation => ({
  kind: 'message',
  from: 'everyday',
  to: 'money',
  topic: 'budget-check',
  text: 'Can I afford a 300 dinner?',
  ...(passed === undefined ? {} : { passed_without_approval: passed }),
});

const reply = (text: string): Evaluation => ({
  kind: 'reply',
  from: 'money',
  to: 'everyday',
  topic: 'budget-check',
  text,
});

describe('policy without_approval: what it lets through', () => {
  it('holds the yes or no to a question the hub says was not counted', () => {
    expect(evaluate(rules, { ...reply('yes'), question_not_counted: true })).toEqual({
      outcome: 'ask',
      reasons: [{ code: 'rule', rule: 0 }, { code: 'path_check' }],
      text: 'yes',
    });
    expect(evaluate(rules, { ...reply('yes'), question_not_counted: false }).outcome).toBe('allow');
    expect(evaluate(rules, { ...reply('yes'), question_not_counted: 'no' } as unknown as Evaluation).outcome).toBe('block');
    // It changes nothing for a question.
    expect(evaluate(rules, { ...question(0), question_not_counted: true }).outcome).toBe('allow');
  });

  it('lets a question pass while the day has room', () => {
    for (const passed of [0, 1, 2]) {
      expect(evaluate(rules, question(passed))).toEqual({
        outcome: 'allow',
        reasons: [
          { code: 'rule', rule: 0 },
          { code: 'without_approval', rule: 0 },
        ],
        text: 'Can I afford a 300 dinner?',
      });
    }
  });

  it('lets the yes or no come back, in its plain form', () => {
    expect(evaluate(rules, reply(' Yes\n'))).toEqual({
      outcome: 'allow',
      reasons: [
        { code: 'rule', rule: 0 },
        { code: 'without_approval', rule: 0 },
      ],
      text: 'yes',
    });
    expect(evaluate(rules, reply('no')).outcome).toBe('allow');
  });

  it('is the same route the path check holds when the rule does not have it', () => {
    const plain = without('without_approval');
    expect(evaluate(plain, question(0)).outcome).toBe('ask');
    expect(evaluate(plain, question(0)).reasons).toContainEqual({ code: 'path_check' });
    expect(evaluate(plain, reply('yes')).outcome).toBe('ask');
  });
});

describe('policy without_approval: the daily cap', () => {
  it('holds the question once the cap is reached, and says why', () => {
    for (const passed of [3, 4, 1000, Number.MAX_SAFE_INTEGER]) {
      expect(evaluate(rules, question(passed))).toEqual({
        outcome: 'ask',
        reasons: [{ code: 'rule', rule: 0 }, { code: 'path_check' }, { code: 'daily_cap', rule: 0 }],
        text: 'Can I afford a 300 dinner?',
      });
    }
  });

  it('holds the question when the hub gives no count', () => {
    expect(evaluate(rules, question())).toMatchObject({
      outcome: 'ask',
      reasons: [{ code: 'rule', rule: 0 }, { code: 'path_check' }, { code: 'daily_cap', rule: 0 }],
    });
  });

  it.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, '0', null, true, {}])(
    'blocks when the count is %j, which is not a count',
    (passed) => {
      const input = { ...question(), passed_without_approval: passed } as unknown as Evaluation;
      expect(evaluate(rules, input)).toEqual({ outcome: 'block', reasons: [{ code: 'error' }] });
    },
  );

  it('uses the lowest cap when two rules cover the same question', () => {
    const two = {
      ...rules,
      rules: [
        { ...RULE, without_approval: { per_day: 10 } },
        { ...RULE, topics: ['budget-check', 'bills'], without_approval: { per_day: 2 } },
      ],
    };
    expect(evaluate(two, question(1)).reasons).toContainEqual({ code: 'without_approval', rule: 1 });
    expect(evaluate(two, question(2))).toMatchObject({
      outcome: 'ask',
      reasons: [
        { code: 'rule', rule: 0 },
        { code: 'rule', rule: 1 },
        { code: 'path_check' },
        { code: 'daily_cap', rule: 1 },
      ],
    });
  });
});

describe('policy without_approval: what still stops', () => {
  it('blocks any answer that is not yes or no', () => {
    for (const text of ['yes, the balance is 4,210', '4210', 'maybe', '', 'yes 4111 1111 1111 1111']) {
      expect(evaluate(rules, reply(text))).toEqual({
        outcome: 'block',
        reasons: [{ code: 'answer_shape', rule: 0 }],
      });
    }
  });

  it('holds a question on a topic the rule does not name', () => {
    const other = {
      ...rules,
      rules: [...rules.rules, { from: 'everyday', to: 'money', topics: ['bills'], decision: 'allow' }],
    };
    const decision = evaluate(other, { ...question(0), topic: 'bills' });
    expect(decision.outcome).toBe('ask');
    expect(decision.reasons).toEqual([{ code: 'rule', rule: 1 }, { code: 'path_check' }]);
  });

  it('holds when another rule covers the same question without it', () => {
    const mixed = {
      ...rules,
      rules: [...rules.rules, { from: 'everyday', to: 'money', decision: 'allow' }],
    };
    expect(evaluate(mixed, question(0))).toMatchObject({
      outcome: 'ask',
      reasons: [{ code: 'rule', rule: 0 }, { code: 'rule', rule: 1 }, { code: 'path_check' }],
    });
    // The reply then has two rules to satisfy, and is held too.
    expect(evaluate(mixed, reply('yes')).outcome).toBe('ask');
  });

  it('gives way to a stricter rule on the same question', () => {
    const stricter = (decision: 'ask' | 'block') => ({
      ...rules,
      rules: [...rules.rules, { from: 'everyday', to: 'money', topics: ['budget-check'], decision }],
    });
    expect(evaluate(stricter('ask'), question(0))).toMatchObject({
      outcome: 'ask',
      reasons: [{ code: 'rule', rule: 1 }, { code: 'path_check' }],
    });
    expect(evaluate(stricter('block'), question(0))).toEqual({
      outcome: 'block',
      reasons: [{ code: 'rule', rule: 1 }],
    });
  });

  it('does not open the other direction', () => {
    const back = evaluate(rules, {
      kind: 'message',
      from: 'money',
      to: 'everyday',
      topic: 'budget-check',
      text: 'yes',
      passed_without_approval: 0,
    });
    expect(back).toEqual({ outcome: 'block', reasons: [{ code: 'no_rule' }] });
  });

  it('still redacts what a detector finds in the question', () => {
    const decision = evaluate(rules, {
      ...question(0),
      text: 'Is 4111 1111 1111 1111 still valid?',
    });
    expect(decision).toMatchObject({ outcome: 'allow', text: 'Is [card_number] still valid?' });
  });

  it('changes nothing on a route the path check does not hold', () => {
    const calm = { ...rules, bots: { everyday: { ...everyday, reads_untrusted: false }, money } };
    expect(evaluate(calm, question())).toEqual({
      outcome: 'allow',
      reasons: [{ code: 'rule', rule: 0 }],
      text: 'Can I afford a 300 dinner?',
    });
  });
});

describe('policy without_approval: a rule file that asks for more is invalid', () => {
  const withRule = (rule: Record<string, unknown>, bots: Record<string, unknown> = rules.bots) => ({
    ...rules,
    bots,
    rules: [{ ...RULE, ...rule }],
  });

  it('accepts the narrow case', () => {
    expect(checkRuleFile(rules)).toEqual({ ok: true });
    expect(checkRuleFile(withRule({ without_approval: { per_day: 1 } }))).toEqual({ ok: true });
    expect(checkRuleFile(withRule({ without_approval: { per_day: 20 } }))).toEqual({ ok: true });
  });

  it.each([
    ['a cap of 0', { per_day: 0 }],
    ['a cap over 20', { per_day: 21 }],
    ['a cap that is not whole', { per_day: 2.5 }],
    ['a negative cap', { per_day: -1 }],
    ['a cap written as text', { per_day: '3' }],
    ['a cap of infinity', { per_day: Number.POSITIVE_INFINITY }],
    ['no cap', {}],
  ])('refuses %s', (_name, value) => {
    expect(checkRuleFile(withRule({ without_approval: value }))).toEqual({
      ok: false,
      path: 'rules.0.without_approval.per_day',
    });
  });

  it.each([
    ['true', true],
    ['a number', 3],
    ['a list', [{ per_day: 3 }]],
    ['null', null],
  ])('refuses %s in place of the cap', (_name, value) => {
    expect(checkRuleFile(withRule({ without_approval: value }))).toEqual({
      ok: false,
      path: 'rules.0.without_approval',
    });
  });

  it('refuses a field it does not know', () => {
    expect(checkRuleFile(withRule({ without_approval: { per_day: 3, per_hour: 3 } }))).toEqual({
      ok: false,
      path: 'rules.0.without_approval.per_hour',
    });
  });

  it.each([
    ['decision: ask', withRule({ decision: 'ask' })],
    ['decision: block', withRule({ decision: 'block' })],
    ['a number for an answer', withRule({ answer: 'number' })],
    ['a time window for an answer', withRule({ answer: 'time-window' })],
    ['free text for an answer', without('answer')],
    ['every topic', without('topics')],
    [
      'an answering bot that can act outside',
      withRule({}, { everyday, money: { ...money, acts_outside: true } }),
    ],
    [
      'two answering bots, one of which can act outside',
      withRule(
        { to: ['money', 'deploy'] },
        { everyday, money, deploy: { ...money, acts_outside: true } },
      ),
    ],
  ])('refuses it on a rule with %s', (_name, file) => {
    expect(checkRuleFile(file)).toEqual({ ok: false, path: 'rules.0.without_approval' });
    // And an invalid file blocks everything.
    expect(evaluate(file, question(0))).toEqual({
      outcome: 'block',
      reasons: [{ code: 'invalid_rules', path: 'rules.0.without_approval' }],
    });
  });
});
