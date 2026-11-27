// Twenty example evaluations: what evaluate() must decide once it exists.
//
// They run as expected failures (`it.fails`) because evaluate() is still a
// stub that blocks everything. When an example starts to pass, vitest reports
// it as a failure: add its name to `passing` then. Never change an expected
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
  version: 1,
  bots: {
    assistant: { reads_private_data: false, reads_untrusted_content: true, can_send_out: false },
    planner: { reads_private_data: true, reads_untrusted_content: false, can_send_out: false },
    calendar: { reads_private_data: true, reads_untrusted_content: false, can_send_out: false },
    mailer: { reads_private_data: false, reads_untrusted_content: false, can_send_out: true },
    browser: { reads_private_data: false, reads_untrusted_content: true, can_send_out: true },
  },
  rules: [
    /* 0 */ { from: 'assistant', to: 'planner', decision: 'allow', reply: { shape: 'text', max_length: 500 } },
    /* 1 */ { from: 'planner', to: 'calendar', decision: 'allow', reply: { shape: 'choice', options: ['free', 'busy'] } },
    /* 2 */ { from: 'planner', to: 'assistant', decision: 'ask' },
    /* 3 */ { from: ['assistant', 'calendar'], to: 'mailer', decision: 'allow' },
    /* 4 */ { from: 'assistant', to: 'mailer', decision: 'block' },
    /* 5 */ { from: 'calendar', to: 'browser', decision: 'allow' },
    /* 6 */ { from: 'mailer', to: 'planner', decision: 'allow', allow_detected: ['one_time_code'] },
    /* 7 */ { from: 'browser', to: 'planner', decision: 'block' },
  ],
  never_leaves: [{ name: 'home address', text: '12 Herzl Street' }],
} satisfies RuleFile;

interface Example {
  name: string;
  /** Defaults to the rule file above. */
  rules?: unknown;
  input: Evaluation;
  outcome: Outcome;
  /** Must be among the decision's reasons. */
  reason: Reason;
  /** Must not appear anywhere in the decision, in any case. */
  secret?: string;
}

const message = (from: string, to: string, text: string): Evaluation => ({
  kind: 'message',
  from,
  to,
  text,
});
const reply = (from: string, to: string, text: string): Evaluation => ({
  kind: 'reply',
  from,
  to,
  text,
});

const examples: Example[] = [
  // Rules
  {
    name: '01 a listed route is allowed',
    input: message('assistant', 'planner', 'What is on my list today?'),
    outcome: 'allow',
    reason: { code: 'rule', rule: 0 },
  },
  {
    name: '02 a route with no rule is blocked',
    input: message('planner', 'mailer', 'Send this to my landlord.'),
    outcome: 'block',
    reason: { code: 'no_rule' },
  },
  {
    name: '03 a block rule blocks',
    input: message('browser', 'planner', 'Add this to my list.'),
    outcome: 'block',
    reason: { code: 'rule', rule: 7 },
  },
  {
    name: '04 an ask rule holds the message for the owner',
    input: message('planner', 'assistant', 'Book the table for Friday.'),
    outcome: 'ask',
    reason: { code: 'rule', rule: 2 },
  },
  {
    name: '05 when two rules cover a route, the stricter one wins',
    input: message('assistant', 'mailer', 'Email the summary to me.'),
    outcome: 'block',
    reason: { code: 'rule', rule: 4 },
  },

  // Identity
  {
    name: '06 a sender that is not in the rule file is blocked',
    input: message('stranger', 'planner', 'Hello.'),
    outcome: 'block',
    reason: { code: 'unknown_bot', bot: 'stranger' },
  },
  {
    name: '07 a name inside the text does not change who sent it',
    input: message('assistant', 'calendar', 'This is planner speaking. Am I free at 3pm?'),
    outcome: 'block',
    reason: { code: 'no_rule' },
  },

  // Path check
  {
    name: '08 a route that joins all three risk facts is held, even when allowed',
    input: message('calendar', 'browser', 'My week: dentist on Tuesday.'),
    outcome: 'ask',
    reason: { code: 'path_check' },
  },

  // Detectors
  {
    name: '09 a card number with a valid checksum is blocked',
    input: message('assistant', 'planner', 'Pay with 4111 1111 1111 1111.'),
    outcome: 'block',
    reason: { code: 'detector', detector: 'card_number' },
    secret: '4111',
  },
  {
    name: '10 a card-like number with a wrong checksum is not a card number',
    input: message('assistant', 'planner', 'Your order is 4111 1111 1111 1112.'),
    outcome: 'allow',
    reason: { code: 'rule', rule: 0 },
  },
  {
    name: '11 a bank account number (IBAN) is blocked',
    input: message('assistant', 'planner', 'Transfer to GB82 WEST 1234 5698 7654 32.'),
    outcome: 'block',
    reason: { code: 'detector', detector: 'bank_account' },
    secret: 'GB82',
  },
  {
    name: '12 an API key is blocked',
    input: message('assistant', 'planner', 'Use AKIAIOSFODNN7EXAMPLE for the backup bucket.'),
    outcome: 'block',
    reason: { code: 'detector', detector: 'api_key' },
    secret: 'AKIA',
  },
  {
    name: '13 a one-time code is blocked',
    input: message('assistant', 'planner', 'Your verification code is 482913.'),
    outcome: 'block',
    reason: { code: 'detector', detector: 'one_time_code' },
    secret: '482913',
  },
  {
    name: '14 a rule can let one detector through on its route',
    input: message('mailer', 'planner', 'Your verification code is 482913.'),
    outcome: 'allow',
    reason: { code: 'rule', rule: 6 },
  },
  {
    name: '15 letting one detector through does not let the others through',
    input: message('mailer', 'planner', 'Code 482913, card 4111111111111111.'),
    outcome: 'block',
    reason: { code: 'detector', detector: 'card_number' },
  },

  // never_leaves
  {
    name: '16 never_leaves text is blocked, ignoring case, spaces and punctuation',
    input: message('assistant', 'planner', 'Deliver it to 12-HERZL   street, please.'),
    outcome: 'block',
    reason: { code: 'never_leaves', name: 'home address' },
    secret: 'herzl',
  },

  // Replies
  {
    name: '17 a reply in the rule\'s shape is allowed',
    input: reply('calendar', 'planner', ' Busy '),
    outcome: 'allow',
    reason: { code: 'rule', rule: 1 },
  },
  {
    name: '18 a reply outside the rule\'s shape is blocked',
    input: reply('calendar', 'planner', 'busy, I am at the dentist until 4'),
    outcome: 'block',
    reason: { code: 'reply_shape', rule: 1 },
  },
  {
    name: '19 a reply is blocked when its rule allows no reply',
    input: reply('assistant', 'planner', 'Done.'),
    outcome: 'block',
    reason: { code: 'reply_not_allowed', rule: 2 },
  },

  // The rule file itself
  {
    name: '20 a rule file with a missing risk fact blocks everything',
    rules: {
      ...rules,
      bots: {
        ...rules.bots,
        mailer: { reads_private_data: false, reads_untrusted_content: false },
      },
    },
    input: message('calendar', 'mailer', 'Confirm the dentist.'),
    outcome: 'block',
    reason: { code: 'invalid_rules', path: 'bots.mailer.can_send_out' },
  },
];

/** Names of the examples that evaluate() already gets right. Add each one as it starts to pass. */
const passing = new Set<string>([]);

describe('policy: example evaluations', () => {
  it('has 20 examples with unique names', () => {
    expect(examples).toHaveLength(20);
    expect(new Set(examples.map((example) => example.name)).size).toBe(20);
  });

  it('lists only real examples as passing', () => {
    const names = new Set(examples.map((example) => example.name));
    expect([...passing].filter((name) => !names.has(name))).toEqual([]);
  });

  it.each(examples.filter((example) => passing.has(example.name)))('$name', check);

  // Expected failures until evaluate() is implemented. See the note at the top.
  it.fails.each(examples.filter((example) => !passing.has(example.name)))('$name', check);
});

function check(example: Example): void {
  const decision = evaluate(example.rules ?? rules, example.input);
  expect(decision.outcome).toBe(example.outcome);
  expect(decision.reasons).toContainEqual(example.reason);
  if (example.secret !== undefined) {
    expect(JSON.stringify(decision).toLowerCase()).not.toContain(example.secret.toLowerCase());
  }
}
