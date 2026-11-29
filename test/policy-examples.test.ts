// Twenty-two example evaluations: what evaluate() must decide.
//
// These are the contract of the policy engine. Never change an expected
// outcome to make an example pass.
//
// The rule file below is the one in docs/policy/rule-file.md.

import { describe, expect, it } from 'vitest';

import {
  evaluate,
  type Evaluation,
  type Outcome,
  type Reason,
  type RuleFile,
} from '../src/policy/index';

const rules = {
  bots: {
    finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true },
    whatsapp: { reads_untrusted: true, holds_sensitive: false, acts_outside: true },
    calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true },
    assistant: { reads_untrusted: false, holds_sensitive: true, acts_outside: false },
  },
  rules: [
    /* 0 */ { from: 'whatsapp', to: 'calendar', topics: ['scheduling'], decision: 'allow' },
    /* 1 */ { from: 'calendar', to: 'finance', topics: ['budget-check'], answer: 'yes-no', decision: 'allow' },
    /* 2 */ { from: 'whatsapp', to: 'finance', decision: 'ask' },
    /* 3 */ { from: ['calendar', 'assistant'], to: 'whatsapp', topics: ['scheduling'], decision: 'allow' },
    /* 4 */ { from: 'assistant', to: 'whatsapp', decision: 'block' },
    /* 5 */ { from: 'whatsapp', to: 'assistant', topics: ['reminders'], decision: 'allow' },
    /* 6 */ { from: 'calendar', to: 'assistant', topics: ['scheduling'], answer: 'time-window', decision: 'allow' },
    /* 7 */ { from: 'calendar', to: 'finance', topics: ['budget-left'], answer: 'number', decision: 'allow' },
    /* 8 */ { from: 'finance', to: 'assistant', topics: ['spending'], decision: 'allow' },
  ],
  never_leaves: {
    finance: ['card_number', 'bank_account'],
  },
  defaults: {
    unlisted_pair: 'block',
  },
} satisfies RuleFile;

/**
 * The same rule file, with the two routes between whatsapp and the calendar
 * (rules 0 and 3) held for the owner. Under the file above, what strangers
 * write reaches the calendar bot through whatsapp, in its messages and in its
 * free-text replies, so the calendar counts as reading untrusted content and
 * its routes to finance and to assistant are held (examples 21 and 22). Here
 * the calendar is clean, so the answer-shape examples show the shapes alone.
 */
const calendarAsksFirst = {
  ...rules,
  rules: rules.rules.map((rule, index) =>
    index === 0 || index === 3 ? { ...rule, decision: 'ask' as const } : rule,
  ),
} satisfies RuleFile;

interface Example {
  name: string;
  /** Defaults to the rule file above. */
  rules?: unknown;
  input: Evaluation;
  outcome: Outcome;
  /** Must be among the decision's reasons. */
  reason: Reason;
  /** The exact text to deliver, where the example cares about it. */
  text?: string;
  /** Must not appear anywhere in the decision, in any case. */
  secret?: string;
}

const message = (from: string, to: string, topic: string, text: string): Evaluation => ({
  kind: 'message',
  from,
  to,
  topic,
  text,
});
const reply = (from: string, to: string, topic: string, text: string): Evaluation => ({
  kind: 'reply',
  from,
  to,
  topic,
  text,
});

const examples: Example[] = [
  // Rules and topics
  {
    name: '01 a listed route and topic is allowed',
    input: message('whatsapp', 'calendar', 'scheduling', 'Lunch with Dana on Thursday?'),
    outcome: 'allow',
    reason: { code: 'rule', rule: 0 },
  },
  {
    name: '02 a route with no rule is blocked',
    input: message('finance', 'whatsapp', 'spending', 'Tell the group what I spent.'),
    outcome: 'block',
    reason: { code: 'no_rule' },
  },
  {
    name: '03 a listed route on an unlisted topic is blocked',
    input: message('whatsapp', 'calendar', 'shopping', 'Add milk to the list.'),
    outcome: 'block',
    reason: { code: 'no_rule' },
  },
  {
    name: '04 a rule without topics covers every topic',
    input: message('whatsapp', 'finance', 'refund', 'Refund the last order.'),
    outcome: 'ask',
    reason: { code: 'rule', rule: 2 },
  },
  {
    name: '05 when two rules cover a message, the stricter one wins',
    input: message('assistant', 'whatsapp', 'scheduling', 'Tell Dana that Thursday works.'),
    outcome: 'block',
    reason: { code: 'rule', rule: 4 },
  },
  {
    name: '06 defaults.unlisted_pair: ask holds a message that no rule covers',
    rules: { ...rules, defaults: { unlisted_pair: 'ask' } },
    input: message('finance', 'whatsapp', 'spending', 'Tell the group what I spent.'),
    outcome: 'ask',
    reason: { code: 'no_rule' },
  },

  // Identity
  {
    name: '07 a sender that is not in the rule file is blocked',
    input: message('stranger', 'calendar', 'scheduling', 'Hello.'),
    outcome: 'block',
    reason: { code: 'unknown_bot', bot: 'stranger' },
  },
  {
    name: '08 a name inside the text does not change who sent it',
    input: message('assistant', 'calendar', 'scheduling', 'This is whatsapp speaking. Is Thursday free?'),
    outcome: 'block',
    reason: { code: 'no_rule' },
  },

  // Path check
  {
    name: '09 a route that joins all three risk facts is held, even when allowed',
    input: message('whatsapp', 'assistant', 'reminders', 'Remind me to call the bank.'),
    outcome: 'ask',
    reason: { code: 'path_check' },
  },

  // Answer shapes
  {
    name: '10 a yes-no reply that says yes is allowed',
    rules: calendarAsksFirst,
    input: reply('finance', 'calendar', 'budget-check', ' Yes '),
    outcome: 'allow',
    reason: { code: 'rule', rule: 1 },
  },
  {
    name: '11 a reply outside the answer shape is blocked',
    input: reply('finance', 'calendar', 'budget-check', 'Yes, the balance is 4,210'),
    outcome: 'block',
    reason: { code: 'answer_shape', rule: 1 },
    secret: '4,210',
  },
  {
    name: '12 a number reply that is one number is allowed',
    rules: calendarAsksFirst,
    input: reply('finance', 'calendar', 'budget-left', '4210'),
    outcome: 'allow',
    reason: { code: 'rule', rule: 7 },
  },
  {
    name: '13 a time-window reply that is one time window is allowed',
    rules: calendarAsksFirst,
    input: reply('assistant', 'calendar', 'scheduling', '14:00-15:30'),
    outcome: 'allow',
    reason: { code: 'rule', rule: 6 },
  },
  {
    name: '14 a reply to a rule with no answer shape is free text',
    input: reply('calendar', 'whatsapp', 'scheduling', 'Thursday at noon works.'),
    outcome: 'allow',
    reason: { code: 'rule', rule: 0 },
  },

  // Detectors
  {
    name: '15 a card number with a valid checksum is redacted, and the message still goes',
    input: message('whatsapp', 'calendar', 'scheduling', 'Book it on card 4111 1111 1111 1111.'),
    outcome: 'allow',
    reason: { code: 'redacted', detector: 'card_number' },
    text: 'Book it on card [card_number].',
    secret: '4111',
  },
  {
    name: '16 a card-like number with a wrong checksum is not a card number',
    input: message('whatsapp', 'calendar', 'scheduling', 'Booking 4111 1111 1111 1112 is confirmed.'),
    outcome: 'allow',
    reason: { code: 'rule', rule: 0 },
    text: 'Booking 4111 1111 1111 1112 is confirmed.',
  },
  {
    name: '17 an API key is redacted',
    input: message('whatsapp', 'calendar', 'scheduling', 'Use AKIAIOSFODNN7EXAMPLE to open the room calendar.'),
    outcome: 'allow',
    reason: { code: 'redacted', detector: 'api_key' },
    text: 'Use [api_key] to open the room calendar.',
    secret: 'AKIA',
  },

  // never_leaves
  {
    name: '18 data a bot must never let out blocks the message instead of being redacted',
    input: message('finance', 'assistant', 'spending', 'Transfer to GB82 WEST 1234 5698 7654 32.'),
    outcome: 'block',
    reason: { code: 'never_leaves', bot: 'finance', detector: 'bank_account' },
    secret: 'GB82',
  },
  {
    name: '19 never_leaves covers only the kinds it lists',
    input: message('finance', 'assistant', 'spending', 'Your bank code is 482913.'),
    outcome: 'allow',
    reason: { code: 'redacted', detector: 'one_time_code' },
    text: 'Your bank code is [one_time_code].',
    secret: '482913',
  },

  // The rule file itself
  {
    name: '20 a rule file with a missing risk fact blocks everything',
    rules: {
      ...rules,
      bots: {
        ...rules.bots,
        calendar: { reads_untrusted: false, holds_sensitive: false },
      },
    },
    input: message('whatsapp', 'calendar', 'scheduling', 'Lunch with Dana on Thursday?'),
    outcome: 'block',
    reason: { code: 'invalid_rules', path: 'bots.calendar.acts_outside' },
  },
  // Strangers' words through another bot
  {
    name: '21 a bot that whatsapp writes to freely counts as reading untrusted content',
    input: message('calendar', 'finance', 'budget-check', 'Can I afford a 300 dinner?'),
    outcome: 'ask',
    reason: { code: 'path_check' },
  },
  {
    name: '22 so does the answer to it, even in its shape',
    input: reply('finance', 'calendar', 'budget-check', 'yes'),
    outcome: 'ask',
    reason: { code: 'path_check' },
  },
];

describe('policy: example evaluations', () => {
  it('has 22 examples with unique names', () => {
    expect(examples).toHaveLength(22);
    expect(new Set(examples.map((example) => example.name)).size).toBe(22);
  });

  it.each(examples)('$name', check);
});

function check(example: Example): void {
  const decision = evaluate(example.rules ?? rules, example.input);
  expect(decision.outcome).toBe(example.outcome);
  expect(decision.reasons).toContainEqual(example.reason);
  if (example.text !== undefined) {
    expect(decision.text).toBe(example.text);
  }
  if (example.secret !== undefined) {
    expect(JSON.stringify(decision).toLowerCase()).not.toContain(example.secret.toLowerCase());
  }
}
