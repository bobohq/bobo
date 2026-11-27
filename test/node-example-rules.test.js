// The rule files that people copy must be ones the loader reads and the real
// policy accepts: the example `npm run dev` starts with, and the example on
// the rule-file page of the docs. Both are read from the files themselves, so
// if the loader or the schema changes and an example is left behind, this fails.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { botsInRuleFile, parseRuleFile } from '../src/hub/index';
import { checkRuleFile, evaluate, peersOf } from '../src/policy/index';

const read = (file) => readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8');

const load = (text) => {
  const result = parseRuleFile(text);
  if (!result.ok) throw new Error(result.problem.message);
  return result.rules;
};

describe('node/rules.example.yaml', () => {
  const rules = load(read('node/rules.example.yaml'));

  it('is a rule file the loader reads and the policy accepts', () => {
    expect(checkRuleFile(rules)).toEqual({ ok: true });
  });

  it('lists the bots that a local run registers', () => {
    expect(botsInRuleFile(rules).map((bot) => bot.id)).toEqual(['calendar', 'finance']);
  });

  it('opens what CONTRIBUTING.md says it opens', () => {
    expect(peersOf(rules, 'calendar')).toEqual([
      { bot: 'finance', topics: ['budget-check'], any_topic: false },
    ]);
    expect(peersOf(rules, 'finance')).toEqual([]);
    const message = { kind: 'message', from: 'calendar', to: 'finance', topic: 'budget-check' };
    expect(evaluate(rules, { ...message, text: 'Is there budget left?' }).outcome).toBe('allow');
    expect(evaluate(rules, { ...message, topic: 'gossip', text: 'hi' }).outcome).toBe('block');
  });

  it('limits the answer to yes or no, read as text and not as true or false', () => {
    expect(rules.rules[0].answer).toBe('yes-no');
    const reply = { kind: 'reply', from: 'finance', to: 'calendar', topic: 'budget-check' };
    expect(evaluate(rules, { ...reply, text: 'yes' }).outcome).toBe('allow');
    expect(evaluate(rules, { ...reply, text: 'Yes, 4,210 left' }).outcome).toBe('block');
  });
});

describe('the example in docs/policy/rule-file.md', () => {
  const page = read('docs/policy/rule-file.md');
  const blocks = [...page.matchAll(/^```yaml\n([\s\S]*?)^```$/gm)].map((match) => match[1]);

  it('is on the page', () => {
    expect(blocks.length).toBeGreaterThan(0);
  });

  it('is a rule file the loader reads and the policy accepts, every yaml block of it', () => {
    for (const block of blocks) {
      expect(parseRuleFile(block)).toMatchObject({ ok: true });
      expect(checkRuleFile(load(block))).toEqual({ ok: true });
    }
  });

  it('decides what the page says it decides', () => {
    const rules = load(blocks[0]);
    expect(Object.keys(rules.bots)).toEqual(['finance', 'whatsapp', 'calendar', 'assistant']);
    expect(rules.rules).toHaveLength(9);
    expect(rules.rules[1]).toEqual({
      from: 'calendar',
      to: 'finance',
      topics: ['budget-check'],
      answer: 'yes-no',
      decision: 'allow',
    });
    const outcome = (from, to, topic, text) =>
      evaluate(rules, { kind: 'message', from, to, topic, text }).outcome;
    expect(outcome('whatsapp', 'calendar', 'scheduling', 'Lunch at 1?')).toBe('allow');
    // Every request from whatsapp to finance goes to the owner first.
    expect(outcome('whatsapp', 'finance', 'anything', 'hi')).toBe('ask');
    // The path check: allowed by the rule, held because of the risk facts.
    expect(outcome('whatsapp', 'assistant', 'reminders', 'Call mum')).toBe('ask');
    expect(outcome('assistant', 'whatsapp', 'scheduling', 'hi')).toBe('block');
    expect(outcome('finance', 'whatsapp', 'scheduling', 'hi')).toBe('block');
    // never_leaves: a card number in anything finance sends blocks it.
    expect(outcome('finance', 'assistant', 'spending', 'card 4111 1111 1111 1111')).toBe('block');
  });
});
