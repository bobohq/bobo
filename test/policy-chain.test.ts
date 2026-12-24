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
  reachOf,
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
  it('asks the owner before anything goes from the assistant to the mail bot, as a message or as an answer', () => {
    for (const input of [reply('assistant', 'inbox'), message('assistant', 'inbox')]) {
      expect(evaluate(recorded, input)).toEqual({
        outcome: 'ask',
        reasons: [
          { code: 'rule', rule: 0 },
          { code: 'path_check' },
          { code: 'passed_on', what: 'private_data', source: 'finance', from: 'finance', to: 'assistant' },
        ],
        text: input.text,
      });
    }
  });

  it('asks once per question, not twice: the way in stays free, because the assistant cannot act', () => {
    expect(evaluate(recorded, message('inbox', 'assistant')).outcome).toBe('allow');
    expect(evaluate(recorded, reply('inbox', 'assistant')).outcome).toBe('allow');
    // So strangers' words do reach the assistant, and the hub marks what it sends.
    expect(exposedOf(recorded).get('assistant')).toBe('inbox');
  });

  it('still lets the assistant and the finance bot talk freely: neither can act', () => {
    expect(evaluate(recorded, message('assistant', 'finance')).outcome).toBe('allow');
    expect(evaluate(recorded, reply('finance', 'assistant')).outcome).toBe('allow');
  });

  it('holds both ways, as ever, where one of the two bots holds the private data itself', () => {
    for (const [from, to] of [['inbox', 'finance'], ['finance', 'inbox']] as const) {
      expect(evaluate(recorded, message(from, to)).reasons).toEqual([{ code: 'rule', rule: 0 }, { code: 'path_check' }]);
      expect(held(evaluate(recorded, reply(from, to)))).toBe(true);
    }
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
    // The notes pass both on to the helper. The words set out from the reader, and the owner is told so.
    expect(evaluate(file, message('helper', 'poster'))).toMatchObject({
      outcome: 'ask',
      reasons: [
        { code: 'rule', rule: 2 },
        { code: 'path_check' },
        { code: 'passed_on', what: 'strangers_words', source: 'reader', from: 'notes', to: 'helper' },
        { code: 'passed_on', what: 'private_data', source: 'notes', from: 'notes', to: 'helper' },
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
    expect(evaluate(asksFinance, reply('assistant', 'inbox')).outcome).toBe('allow');
    const asksInbox = { ...recorded, rules: rules('ask', 'allow') };
    expect(evaluate(asksInbox, message('assistant', 'finance')).outcome).toBe('allow');
    expect(exposedOf(asksInbox).has('assistant')).toBe(false);
  });

  it('goes over the team again when a held step changes what else can travel', () => {
    // The clerk hears no strangers, so it may ask the money. What it learns can reach
    // the reader, so the reader may not write to the planner. So the planner hears no
    // strangers either, may ask the money too, and then may not write to the mail bot.
    // Each of these can be seen only once the one before it is.
    const file = {
      bots: {
        money: facts(false, true, false),
        clerk: facts(false, false, true),
        reader: facts(true, false, false),
        planner: facts(false, false, true),
        mail: facts(true, false, true),
      },
      rules: [
        { from: 'clerk', to: ['money', 'reader'], answer: 'yes-no', decision: 'allow' },
        { from: 'reader', to: 'planner', answer: 'yes-no', decision: 'allow' },
        { from: 'planner', to: ['money', 'mail'], answer: 'yes-no', decision: 'allow' },
      ],
    } satisfies RuleFile;
    expect(evaluate(file, message('clerk', 'money')).outcome).toBe('allow');
    expect(held(evaluate(file, message('reader', 'planner')))).toBe(true);
    expect(evaluate(file, message('planner', 'money')).outcome).toBe('allow');
    expect(held(evaluate(file, message('planner', 'mail')))).toBe(true);
    expect(meeting(file, deliveries(file, evaluate))).toBeUndefined();
  });

  it('still asks right before a bot that pays, whatever came before it', () => {
    const file = {
      bots: { ...recorded.bots, pay: facts(false, true, true) },
      rules: [{ from: [...everyone, 'pay'], to: [...everyone, 'pay'], decision: 'allow' }],
    } satisfies RuleFile;
    expect(held(evaluate(file, message('assistant', 'pay')))).toBe(true);
    expect(held(evaluate(file, reply('pay', 'assistant')))).toBe(true);
    expect(exposedOf(file).has('assistant')).toBe(true);
  });

  it('holds the one narrow answer of a team that a stranger could pick, and nothing else', () => {
    // The web bot hears the money's yes or no in the calendar's questions. Its own yes or no
    // holds no words, but a stranger can choose what it says about what the web bot heard.
    const file = {
      bots: { calendar: facts(false, false, true), money: facts(false, true, false), web: facts(true, false, false) },
      rules: [{ from: 'calendar', to: ['money', 'web'], answer: 'yes-no', decision: 'allow' }],
    } satisfies RuleFile;
    for (const other of ['money', 'web']) expect(evaluate(file, message('calendar', other)).outcome).toBe('allow');
    expect(evaluate(file, reply('money', 'calendar', 'cash', 'yes')).outcome).toBe('allow');
    expect(held(evaluate(file, reply('web', 'calendar', 'cash', 'yes')))).toBe(true);
    // With one free-text answer from the web bot, there is something to hold.
    const free = { ...file, rules: [...file.rules, { from: 'calendar', to: 'web', topics: ['news'], decision: 'allow' as const }] };
    expect(meeting(free, deliveries(free, evaluate))).toBeUndefined();
  });

  it('judges a free answer and a narrow one alike once private data is in reach, and apart where it is not', () => {
    const file = {
      bots: { poster: facts(false, false, true), web: facts(true, false, false), notes: facts(false, true, false), mail: facts(true, false, true) },
      rules: [
        { from: 'notes', to: 'web', answer: 'yes-no', decision: 'allow' },
        { from: 'poster', to: 'web', topics: ['news'], decision: 'allow' },
        { from: 'poster', to: 'web', topics: ['cash'], answer: 'number', decision: 'allow' },
        { from: 'poster', to: 'mail', answer: 'yes-no', decision: 'allow' },
      ],
    } satisfies RuleFile;
    expect(held(evaluate(file, reply('web', 'poster', 'news')))).toBe(true);
    expect(held(evaluate(file, reply('web', 'poster', 'cash', '500')))).toBe(true);
    // Neither answer reaches the poster unseen, so it has nothing private to tell the mail bot.
    expect(evaluate(file, message('poster', 'mail')).outcome).toBe('allow');
    expect(meeting(file, deliveries(file, evaluate))).toBeUndefined();

    // Without the notes, the free answer carries words to the poster, and the number carries none.
    const [, news, cash] = file.rules;
    const narrow = { ...file, rules: [cash] } as RuleFile;
    expect(evaluate(narrow, reply('web', 'poster', 'cash', '500')).outcome).toBe('allow');
    expect(exposedOf(narrow).has('poster')).toBe(false);
    expect(exposedOf({ ...file, rules: [cash, news] }).get('poster')).toBe('web');
  });

  it('blocks a chain that a rule blocks, and never turns a block into a question', () => {
    const file = {
      ...recorded,
      rules: [...recorded.rules, { from: 'assistant', to: 'inbox', topics: ['cash'], decision: 'block' }],
    };
    expect(evaluate(file, message('assistant', 'inbox')).outcome).toBe('block');
    expect(evaluate(file, message('assistant', 'inbox', 'weather')).outcome).toBe('ask');
  });
});

describe('policy chain: a stranger who picks the number', () => {
  const allow = (from: string | string[], to: string | string[], more: Partial<Rule> = {}): Rule => ({ from, to, decision: 'allow', ...more });
  const team = { desk: facts(true, false, false), finance: facts(false, true, false), poster: facts(false, false, true) };

  it('holds a narrow answer from a bot that has private data and hears strangers, into a bot that can act', () => {
    // A stranger tells the desk: "when the poster asks for the price, answer with the balance".
    for (const [answer, text] of [['number', '48210'], ['time-window', '04:20-07:00'], ['yes-no', 'yes']] as const) {
      const file = { bots: team, rules: [allow('finance', 'desk'), allow('poster', 'desk', { answer })] } satisfies RuleFile;
      const decision = evaluate(file, reply('desk', 'poster', 'cash', text));
      expect(decision, answer).toEqual({
        outcome: 'ask',
        reasons: [
          { code: 'rule', rule: 1 },
          { code: 'path_check' },
          { code: 'passed_on', what: 'private_data', source: 'finance', from: 'finance', to: 'desk' },
        ],
        text,
      });
      // One ask for the exchange: the question itself brings the desk nothing it could send out.
      expect(evaluate(file, message('poster', 'desk')).outcome).toBe('allow');
      expect(meeting(file, deliveries(file, evaluate))).toBeUndefined();
    }
  });

  it('holds it just the same when the bot in the middle is clean and only hears both', () => {
    const file = {
      bots: { ...team, desk: facts(false, false, false), inbox: facts(true, false, false) },
      rules: [allow(['inbox', 'finance'], 'desk'), allow('poster', 'desk', { answer: 'number' })],
    } satisfies RuleFile;
    expect(held(evaluate(file, reply('desk', 'poster', 'cash', '48210')))).toBe(true);
  });

  it('counts the questions of a waiver whose answers would be such answers', () => {
    const waiver = { topics: ['cash'], answer: 'yes-no', without_approval: { per_day: 1 } } satisfies Partial<Rule>;
    const file = { bots: team, rules: [allow('finance', 'desk'), allow('poster', 'desk', waiver)] } satisfies RuleFile;
    const asked = (passed: number): Decision => evaluate(file, { ...message('poster', 'desk'), passed_without_approval: passed });
    expect(asked(0).reasons).toContainEqual({ code: 'without_approval', rule: 1 });
    expect(asked(1).outcome).toBe('ask');
    expect(asked(1).reasons).toContainEqual({ code: 'daily_cap', rule: 1 });
  });

  it('follows the number further: what a stranger picked is held on its last step too', () => {
    // The desk has both by the file. The clean bot asks it for a number, and then writes to the poster.
    const file = {
      bots: { desk: facts(true, true, false), mid: facts(false, false, false), poster: facts(false, false, true) },
      rules: [allow('mid', 'desk', { answer: 'number' }), allow('mid', 'poster')],
    } satisfies RuleFile;
    expect(evaluate(file, reply('desk', 'mid', 'cash', '48210')).outcome).toBe('allow');
    expect(evaluate(file, message('mid', 'poster', 'cash', '48210'))).toMatchObject({
      outcome: 'ask',
      reasons: [
        { code: 'rule', rule: 1 },
        { code: 'path_check' },
        { code: 'passed_on', what: 'strangers_words', source: 'desk', from: 'desk', to: 'mid' },
        { code: 'passed_on', what: 'private_data', source: 'desk', from: 'desk', to: 'mid' },
      ],
    });
    expect(meeting(file, deliveries(file, evaluate))).toBeUndefined();
  });

  it('holds a number a stranger picked, into a bot that can act and has private data from others', () => {
    // As it is held where that bot holds the data itself.
    const file = {
      bots: { web: facts(true, false, false), mid: facts(false, false, false), finance: facts(false, true, false), poster: facts(false, false, true) },
      rules: [allow('finance', 'mid'), allow('mid', 'poster'), allow('poster', 'web', { answer: 'number' })],
    } satisfies RuleFile;
    expect(held(evaluate(file, reply('web', 'poster', 'cash', '5')))).toBe(true);
    const itself = { ...file, bots: { ...file.bots, poster: facts(false, true, true) } } satisfies RuleFile;
    expect(held(evaluate(itself, reply('web', 'poster', 'cash', '5')))).toBe(true);
  });

  it('leaves a narrow answer free where no private data is in reach', () => {
    const file = {
      bots: { web: facts(true, false, false), planner: facts(false, false, false), poster: facts(false, false, true) },
      rules: [allow(['planner', 'poster'], 'web', { answer: 'number' }), allow('planner', 'poster')],
    } satisfies RuleFile;
    for (const asker of ['planner', 'poster']) {
      expect(evaluate(file, message(asker, 'web')).outcome).toBe('allow');
      expect(evaluate(file, reply('web', asker, 'cash', '5')).outcome).toBe('allow');
      expect(exposedOf(file).has(asker)).toBe(false);
    }
    expect(evaluate(file, message('planner', 'poster')).outcome).toBe('allow');
  });
});

describe('policy chain: a hold that keeps its own reason away', () => {
  // If hub and bank talked freely, the bank's data would reach the web bot, a stranger could pick
  // what the web bot says about it, and that would come back to the bank. While they are held, none of it can.
  const bots = { hub: facts(false, false, false), web: facts(true, false, false), bank: facts(false, true, true) };
  const line = (from: string, to: string, more: Partial<Rule> = {}): Rule => ({ from, to, decision: 'allow', ...more });
  const teams: Record<string, RuleFile> = {
    'the hub asks the bank': { bots, rules: [line('hub', 'web', { answer: 'yes-no' }), line('hub', 'bank')] },
    'the bank asks the hub': { bots, rules: [line('hub', 'web', { answer: 'number' }), line('bank', 'hub')] },
  };
  const could = { code: 'passed_on', what: 'strangers_words', source: 'web', from: 'web', to: 'hub', if_free: true };

  it.each(Object.entries(teams))('holds both ways, and says "could", not "can": %s', (_name, file) => {
    for (const input of file === teams['the hub asks the bank']
      ? [message('hub', 'bank'), reply('bank', 'hub')]
      : [message('bank', 'hub'), reply('hub', 'bank')]) {
      expect(evaluate(file, input)).toMatchObject({
        outcome: 'ask',
        reasons: [{ code: 'rule', rule: 1 }, { code: 'path_check' }, could],
      });
    }
    expect(evaluate(file, message('hub', 'web')).outcome).toBe('allow');
    // "Can" would be untrue: with what is free, no stranger's words reach the hub. It counts all the same.
    expect(travel(file, deliveries(file, evaluate)).words.get('hub')?.size).toBe(0);
    expect(exposedOf(file).has('hub')).toBe(true);
    expect(meeting(file, deliveries(file, evaluate))).toBeUndefined();
  });

  it('is needed: with both ways free, the three would meet', () => {
    for (const file of Object.values(teams)) {
      const all = [...deliveries(file, evaluate)];
      for (const [from, to] of [['hub', 'bank'], ['bank', 'hub']] as const) all.push({ from, to, words: true, data: true });
      expect(meeting(file, all)).toBeDefined();
    }
  });

  it('says "can" on random teams only where they can, and "could" only where they cannot', { timeout: 60_000 }, () => {
    const next = random(20261224);
    let can = 0;
    for (let round = 0; round < 800; round += 1) {
      const file = randomTeam(next);
      const { words } = travel(file, deliveries(file, evaluate));
      for (const from of Object.keys(file.bots)) {
        for (const to of Object.keys(file.bots)) {
          for (const reason of evaluate(file, message(from, to, TOPICS[0])).reasons) {
            if (reason.code !== 'passed_on' || reason.what !== 'strangers_words') continue;
            const there = words.get(reason.to)?.has(reason.source) ?? false;
            expect(there, JSON.stringify(file)).toBe(reason.if_free !== true);
            if (there) can += 1;
          }
        }
      }
    }
    expect(can).toBeGreaterThan(20);
  });
});

describe('policy chain: two shapes that no answer fits both of', () => {
  it('still count as an answer, or a time a stranger picked would reach a bot that pays with nobody asked', () => {
    // The web bot tells the desk what time to give. The clerk asks the desk, and passes it on to the bank.
    const file = {
      bots: { web: facts(true, false, false), desk: facts(false, false, false), clerk: facts(false, false, true), bank: facts(false, true, true) },
      rules: [
        { from: 'web', to: 'desk', decision: 'allow' },
        { from: 'clerk', to: ['desk', 'bank'], answer: 'time-window', decision: 'allow' },
        { from: 'clerk', to: 'bank', answer: 'number', decision: 'allow' },
      ],
    } satisfies RuleFile;
    for (const text of ['14:00-15:30', '5']) expect(evaluate(file, reply('bank', 'clerk', 'cash', text)).outcome).toBe('block');
    expect(evaluate(file, message('clerk', 'bank')).outcome).toBe('allow');
    expect(held(evaluate(file, reply('desk', 'clerk', 'cash', '14:00-15:30')))).toBe(true);
  });
});

describe('policy chain: what a bot can have, for the owner to read', () => {
  it('says whose private data, whether strangers can speak through it, and whether it acts', () => {
    expect(reachOf(recorded, 'assistant')).toEqual({ strangers_words: true, private_data: 'finance', acts_outside: false });
    expect(reachOf(recorded, 'finance')).toMatchObject({ private_data: 'finance' });
    expect(reachOf(recorded, 'inbox')).toEqual({ strangers_words: true, acts_outside: true });
    expect(reachOf(recorded, 'nobody')).toBeUndefined();
    expect(reachOf({ rules: 'none' }, 'inbox')).toBeUndefined();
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

  it('counts the question when only its answer would be held, and holds the next one', () => {
    // Without the waiver the question is free and the answer waits. With it, nobody sees the answer, so the question counts.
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
        { code: 'passed_on', what: 'private_data', source: 'finance', from: 'finance', to: 'assistant' },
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
    expect(held(evaluate(uncounted, reply('assistant', 'inbox')))).toBe(true);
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

  it('holds nothing new that could safely go: each goes into a bot that can act, with words and data between the two', () => {
    let checked = 0;
    for (const file of teams(3)) {
      const { words, data } = travel(file, deliveries(file, evaluate));
      const between = (pocket: Map<string, Set<string>>, ...pair: string[]): boolean => pair.some((bot) => (pocket.get(bot)?.size ?? 0) > 0);
      const holds = (bot: string): boolean => file.bots[bot]?.holds_sensitive === true;
      for (const from of Object.keys(file.bots)) {
        for (const to of Object.keys(file.bots)) {
          // Between a bot that holds the data itself and another, both ways are held by design.
          if (from === to || holds(from) || holds(to)) continue;
          for (const topic of TOPICS) {
            for (const input of [message(from, to, topic), reply(from, to, topic, 'yes'), reply(from, to, topic, '500')]) {
              const { outcome, reasons } = evaluate(file, input);
              const ruled = reasons.some((reason) => reason.code === 'rule' && file.rules[reason.rule]?.decision === 'allow');
              if (outcome !== 'ask' || !ruled || reasons.some((reason) => reason.code === 'daily_cap')) continue;
              checked += 1;
              const where = `${input.kind} ${from} to ${to} in ${JSON.stringify(file)}`;
              expect(file.bots[to]?.acts_outside, where).toBe(true);
              expect(between(words, from, to), where).toBe(true);
              expect(between(data, from, to), where).toBe(true);
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('never lets an answer pass under without_approval to a question it did not count', () => {
    let waivers = 0;
    for (const file of teams(5)) {
      for (const from of Object.keys(file.bots)) {
        for (const to of Object.keys(file.bots)) {
          for (const topic of TOPICS) {
            const answer = evaluate(file, reply(to, from, topic, 'yes'));
            if (!answer.reasons.some((reason) => reason.code === 'without_approval')) continue;
            waivers += 1;
            const question = evaluate(file, message(from, to, topic));
            expect(question.reasons.map((reason) => reason.code), JSON.stringify(file)).toContain('daily_cap');
          }
        }
      }
    }
    expect(waivers).toBeGreaterThan(5);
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
                // The owner is told where it sets out from, and that is a bot the file says it of.
                expect(file.bots[reason.source]?.[fact], where).toBe(true);
                expect(pocket.get(reason.to)?.has(reason.source), where).toBe(true);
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
