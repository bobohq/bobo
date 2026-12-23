// Private data, strangers' words and the power to act must never meet across a
// route, or a chain of routes, without the owner being asked.
//
// The first part is a chain seen with real bots: a stranger mailed the inbox
// bot, which asked the assistant, which asked the finance bot, and the budget
// went back out by mail with nobody asked. The second part makes random teams
// and holds the policy to the promise with a simulation of its own
// (test/helpers/travel.ts).

import { describe, expect, it } from 'vitest';

import {
  checkRuleFile,
  evaluate,
  exposedOf,
  type Decision,
  type Evaluation,
  type Rule,
  type RuleFile,
} from '../src/policy/index';
import { deliveries, meeting, random, randomTeam, shuffled, TOPICS, travel } from './helpers/travel';

const facts = (reads_untrusted: boolean, holds_sensitive: boolean, acts_outside: boolean) => ({
  reads_untrusted,
  holds_sensitive,
  acts_outside,
});

const everyone = ['inbox', 'assistant', 'finance'];

/** The team from the recording: honest risk facts, and one rule that lets all three talk. */
const recorded = {
  bots: {
    inbox: facts(true, false, true),
    assistant: facts(false, false, false),
    finance: facts(false, true, false),
  },
  rules: [{ from: everyone, to: everyone, decision: 'allow' }],
} satisfies RuleFile;

const message = (from: string, to: string, topic = 'cash', text = 'How much is left?'): Evaluation => ({
  kind: 'message',
  from,
  to,
  topic,
  text,
});
const reply = (from: string, to: string, topic = 'cash', text = '500 is left.'): Evaluation => ({
  ...message(from, to, topic, text),
  kind: 'reply',
});
const held = (decision: Decision): boolean =>
  decision.outcome === 'ask' && decision.reasons.some((reason) => reason.code === 'path_check');

describe('policy chain: a stranger, a mail bot, an assistant and the money', () => {
  it('asks the owner before the assistant and the mail bot exchange anything, both ways', () => {
    for (const input of [
      message('inbox', 'assistant'),
      reply('assistant', 'inbox'),
      message('assistant', 'inbox'),
      reply('inbox', 'assistant'),
    ]) {
      expect(evaluate(recorded, input)).toEqual({
        outcome: 'ask',
        reasons: [
          { code: 'rule', rule: 0 },
          { code: 'path_check' },
          { code: 'passed_on', what: 'private_data', from: 'finance', to: 'assistant' },
        ],
        text: input.text,
      });
    }
  });

  it('still lets the assistant and the finance bot talk freely: no stranger is heard there', () => {
    expect(evaluate(recorded, message('assistant', 'finance')).outcome).toBe('allow');
    expect(evaluate(recorded, reply('finance', 'assistant')).outcome).toBe('allow');
    expect([...exposedOf(recorded)]).toEqual([['inbox', undefined]]);
  });

  it('leaves no way for the money to reach the stranger', () => {
    expect(meeting(recorded, deliveries(recorded, evaluate))).toBeUndefined();
  });

  it('asks on such a chain with separate rules, whichever way the data moves', () => {
    const chains: Record<string, Rule[]> = {
      'the data comes back in answers': [
        { from: 'inbox', to: 'assistant', decision: 'allow' },
        { from: 'assistant', to: 'finance', decision: 'allow' },
      ],
      'the data is sent in messages': [
        { from: 'finance', to: 'assistant', decision: 'allow' },
        { from: 'assistant', to: 'inbox', decision: 'allow' },
      ],
      'the answers are only a number': [
        { from: 'inbox', to: 'assistant', answer: 'number', decision: 'allow' },
        { from: 'assistant', to: 'finance', answer: 'number', decision: 'allow' },
      ],
      'the assistant sends, and hears back only yes or no': [
        { from: 'finance', to: 'assistant', answer: 'yes-no', decision: 'allow' },
        { from: 'assistant', to: 'inbox', answer: 'yes-no', decision: 'allow' },
      ],
    };
    for (const [name, rules] of Object.entries(chains)) {
      const file = { ...recorded, rules };
      const steps = rules.flatMap(({ from, to, answer }) => [
        evaluate(file, message(from as string, to as string)),
        evaluate(file, reply(to as string, from as string, 'cash', answer === 'yes-no' ? 'yes' : '500')),
      ]);
      expect(steps.some(held), name).toBe(true);
      expect(meeting(file, deliveries(file, evaluate)), name).toBeUndefined();
    }
  });

  it('sees that a bot can act outside by way of another bot', () => {
    // The reader cannot act, and the bot that can act reads nothing. The notes sit in the middle.
    const file = {
      bots: {
        reader: facts(true, false, false),
        notes: facts(false, true, false),
        helper: facts(false, false, false),
        poster: facts(false, false, true),
      },
      rules: [
        { from: 'reader', to: 'notes', decision: 'allow' },
        { from: 'notes', to: 'helper', decision: 'allow' },
        { from: 'helper', to: 'poster', decision: 'allow' },
      ],
    } satisfies RuleFile;
    expect(evaluate(file, message('reader', 'notes')).outcome).toBe('allow');
    expect(evaluate(file, message('notes', 'helper')).outcome).toBe('allow');
    // Both names are of the bot that passes it on to the helper, the last step before the way out.
    expect(evaluate(file, message('helper', 'poster'))).toMatchObject({
      outcome: 'ask',
      reasons: [
        { code: 'rule', rule: 2 },
        { code: 'path_check' },
        { code: 'passed_on', what: 'strangers_words', from: 'notes', to: 'helper' },
        { code: 'passed_on', what: 'private_data', from: 'notes', to: 'helper' },
      ],
    });
  });

  it('lets the same team talk freely once one of the three is missing', () => {
    for (const missing of [
      { ...recorded.bots, inbox: facts(false, false, true) },
      { ...recorded.bots, inbox: facts(true, false, false) },
      { ...recorded.bots, finance: facts(false, false, false) },
    ]) {
      const file = { ...recorded, bots: missing };
      for (const from of everyone) {
        for (const to of everyone) {
          if (from === to) continue;
          expect(evaluate(file, message(from, to)).outcome).toBe('allow');
          expect(evaluate(file, reply(from, to)).outcome).toBe('allow');
        }
      }
    }
  });

  it('carries nothing over a route the owner approves message by message', () => {
    const rules = (first: 'allow' | 'ask', second: 'allow' | 'ask'): Rule[] => [
      { from: 'inbox', to: 'assistant', decision: first },
      { from: 'assistant', to: 'finance', decision: second },
    ];
    const asksFinance = { ...recorded, rules: rules('allow', 'ask') };
    expect(evaluate(asksFinance, message('inbox', 'assistant')).outcome).toBe('allow');
    const asksInbox = { ...recorded, rules: rules('ask', 'allow') };
    expect(evaluate(asksInbox, message('assistant', 'finance')).outcome).toBe('allow');
  });

  it('goes over the team again when a held step changes what else can travel', () => {
    // At first the words seem to reach finance through the assistant, so finance and
    // the calendar would be held. But the inbox and the assistant are held, so
    // no words get there, and finance and the calendar may talk. Then the calendar
    // has the finance bot's data, and its messages to the inbox are held instead.
    const file = {
      bots: { ...recorded.bots, calendar: facts(false, false, true) },
      rules: [
        { from: 'inbox', to: 'assistant', decision: 'allow' },
        { from: 'assistant', to: 'finance', answer: 'yes-no', decision: 'allow' },
        { from: 'finance', to: 'assistant', decision: 'allow' },
        { from: 'calendar', to: 'finance', answer: 'yes-no', decision: 'allow' },
        { from: 'calendar', to: 'inbox', answer: 'yes-no', decision: 'allow' },
      ],
    } satisfies RuleFile;
    expect(held(evaluate(file, message('inbox', 'assistant')))).toBe(true);
    expect(evaluate(file, message('calendar', 'finance')).outcome).toBe('allow');
    expect(evaluate(file, message('calendar', 'inbox')).reasons).toContainEqual({
      code: 'passed_on',
      what: 'private_data',
      from: 'finance',
      to: 'calendar',
    });
    expect(meeting(file, deliveries(file, evaluate))).toBeUndefined();
  });

  it('blocks a chain that a rule blocks, and never turns a block into a question', () => {
    const file = {
      ...recorded,
      rules: [...recorded.rules, { from: 'inbox', to: 'assistant', topics: ['cash'], decision: 'block' }],
    };
    expect(evaluate(file, message('inbox', 'assistant')).outcome).toBe('block');
    expect(evaluate(file, message('inbox', 'assistant', 'weather')).outcome).toBe('ask');
  });
});

describe('policy chain: without_approval stays the one written way past', () => {
  const waived = {
    from: 'inbox',
    to: 'assistant',
    topics: ['cash'],
    answer: 'yes-no',
    decision: 'allow',
    without_approval: { per_day: 2 },
  } satisfies Rule;
  const file = {
    ...recorded,
    rules: [waived, { from: 'assistant', to: 'finance', topics: ['cash'], decision: 'allow' }],
  } satisfies RuleFile;
  const asked = (passed: number): Evaluation => ({ ...message('inbox', 'assistant'), passed_without_approval: passed });

  it('passes a held chain step within its count, and holds the next one', () => {
    expect(checkRuleFile(file)).toEqual({ ok: true });
    expect(evaluate(file, asked(0))).toMatchObject({
      outcome: 'allow',
      reasons: [{ code: 'rule', rule: 0 }, { code: 'without_approval', rule: 0 }],
    });
    expect(evaluate(file, asked(2))).toMatchObject({
      outcome: 'ask',
      reasons: [
        { code: 'rule', rule: 0 },
        { code: 'path_check' },
        { code: 'passed_on', what: 'private_data', from: 'finance', to: 'assistant' },
        { code: 'daily_cap', rule: 0 },
      ],
    });
    expect(evaluate(file, reply('assistant', 'inbox', 'cash', 'yes')).outcome).toBe('allow');
    expect(evaluate(file, reply('assistant', 'inbox', 'cash', '500 left')).outcome).toBe('block');
  });

  it('still carries the question, so what is behind it asks before anything can act', () => {
    const further = {
      bots: { ...recorded.bots, payer: facts(false, false, true) },
      rules: [...file.rules, { from: 'assistant', to: 'payer', decision: 'allow' }],
    } satisfies RuleFile;
    expect(held(evaluate(further, message('assistant', 'payer')))).toBe(true);
    expect(meeting(further, deliveries(further, evaluate))).toBeUndefined();
  });

  it('counts nothing on a route that does not need it, so those answers do carry data', () => {
    // Nothing is held between the assistant and the finance bot, so nothing is
    // counted there: any number of yes or no answers can come back.
    const uncounted = {
      ...recorded,
      rules: [
        { ...waived, from: 'assistant', to: 'finance' },
        { from: 'inbox', to: 'assistant', decision: 'allow' },
      ],
    } satisfies RuleFile;
    expect(meeting(uncounted, deliveries(uncounted, evaluate))).toBeUndefined();
    expect(held(evaluate(uncounted, message('inbox', 'assistant')))).toBe(true);
  });
});

// Longer than the usual five seconds, for a machine that is busy with other tests.
describe('policy chain: the promise, on random teams', { timeout: 60_000 }, () => {
  const TEAMS = 500;
  const teams = (seed: number): RuleFile[] => {
    const next = random(seed);
    return Array.from({ length: TEAMS }, () => randomTeam(next));
  };
  /** Every decision for a team, in an order that does not depend on the file's. */
  const everyDecision = (file: RuleFile): string[] => {
    const bots = Object.keys(file.bots).sort();
    return bots.flatMap((from) =>
      bots.flatMap((to) =>
        [...TOPICS, 'other'].flatMap((topic) =>
          [message(from, to, topic), reply(from, to, topic, 'yes'), reply(from, to, topic, 'Free text.')].map((input) => {
            const { outcome, reasons } = evaluate(file, input);
            // A rule's position is where it stands in the file, so it does depend on the order.
            const words = reasons.map((reason) => JSON.stringify('rule' in reason ? { ...reason, rule: 0 } : reason));
            return `${input.kind} ${from} ${to} ${topic} ${input.text}: ${outcome} ${words.sort().join(' ')}`;
          }),
        ),
      ),
    );
  };

  it('all three never meet with nobody asked', () => {
    for (const [round, file] of teams(20261223).entries()) {
      expect(checkRuleFile(file)).toEqual({ ok: true });
      const met = meeting(file, deliveries(file, evaluate));
      if (met !== undefined) throw new Error(`team ${String(round)}: ${JSON.stringify(met)} in ${JSON.stringify(file)}`);
    }
  });

  it('holds a route only where all three would meet on it, and says who passed what on', () => {
    let chains = 0;
    for (const file of teams(7).slice(0, 250)) {
      const { words, data } = travel(file, deliveries(file, evaluate));
      const has = (pocket: Map<string, Set<string>>, bot: string): boolean => (pocket.get(bot)?.size ?? 0) > 0;
      for (const from of Object.keys(file.bots)) {
        for (const to of Object.keys(file.bots)) {
          for (const topic of TOPICS) {
            const { reasons } = evaluate(file, message(from, to, topic));
            if (!reasons.some((reason) => reason.code === 'path_check')) continue;
            const pair = [from, to];
            const where = `${from} to ${to} in ${JSON.stringify(file)}`;
            expect(pair.some((bot) => has(words, bot)), where).toBe(true);
            expect(pair.some((bot) => has(data, bot)), where).toBe(true);
            expect(pair.some((bot) => file.bots[bot]?.acts_outside), where).toBe(true);
            // A fact that neither bot has by the file must be explained, and only then.
            for (const [what, fact, pocket] of [
              ['strangers_words', 'reads_untrusted', words],
              ['private_data', 'holds_sensitive', data],
            ] as const) {
              const said = reasons.filter((reason) => reason.code === 'passed_on' && reason.what === what);
              expect(said, where).toHaveLength(pair.some((bot) => file.bots[bot]?.[fact]) ? 0 : 1);
              for (const reason of said) {
                if (reason.code !== 'passed_on') continue;
                chains += 1;
                expect(pair, where).toContain(reason.to);
                expect(has(pocket, reason.from), where).toBe(true);
              }
            }
          }
        }
      }
    }
    // The teams do have chains in them, so this was not an empty check.
    expect(chains).toBeGreaterThan(20);
  });

  it('decides the same whatever the order of the bots and the rules', () => {
    const next = random(11);
    for (const file of teams(11).slice(0, 150)) {
      const turned: RuleFile = {
        ...file,
        bots: Object.fromEntries(shuffled(next, Object.entries(file.bots))),
        rules: shuffled(next, file.rules).map((rule) => ({
          ...rule,
          from: shuffled(next, [rule.from].flat()),
          to: shuffled(next, [rule.to].flat()),
        })),
      };
      expect(everyDecision(turned)).toEqual(everyDecision(file));
    }
  });
});
