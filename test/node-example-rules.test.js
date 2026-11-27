// The rule file that `npm run dev` starts with must be one the real policy
// accepts. If the schema changes and the example is left behind, this fails.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { botsInRuleFile } from '../src/hub/index';
import { checkRuleFile, evaluate, peersOf } from '../src/policy/index';

const file = path.resolve(import.meta.dirname, '../node/rules.example.json');
const rules = JSON.parse(readFileSync(file, 'utf8'));

describe('node/rules.example.json', () => {
  it('is a rule file the policy accepts', () => {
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
});
