// peersOf(): which bots a bot may contact, and on which topics.

import { describe, expect, it } from 'vitest';

import { evaluate, peersOf, type RuleFile } from '../src/policy/index';

const quiet = { reads_untrusted: false, holds_sensitive: false, acts_outside: false };

const rules = {
  bots: { a: quiet, b: quiet, c: quiet, d: quiet },
  rules: [
    { from: 'a', to: 'b', topics: ['scheduling', 'budget'], decision: 'allow' },
    { from: 'a', to: 'b', topics: ['budget'], decision: 'block' },
    { from: 'a', to: 'b', topics: ['errands'], decision: 'ask' },
    { from: 'a', to: 'c', decision: 'ask' },
    { from: 'a', to: 'c', topics: ['secrets'], decision: 'block' },
    { from: 'a', to: 'd', decision: 'block' },
    { from: ['b', 'c'], to: 'a', topics: ['news'], decision: 'allow' },
  ],
} satisfies RuleFile;

describe('policy peers', () => {
  it('lists each bot a rule opens, with its topics in alphabetical order', () => {
    expect(peersOf(rules, 'a')).toEqual([
      { bot: 'b', topics: ['errands', 'scheduling'], any_topic: false },
      { bot: 'c', topics: [], any_topic: true },
    ]);
  });

  it('follows rules that name several senders', () => {
    expect(peersOf(rules, 'b')).toEqual([{ bot: 'a', topics: ['news'], any_topic: false }]);
    expect(peersOf(rules, 'c')).toEqual([{ bot: 'a', topics: ['news'], any_topic: false }]);
  });

  it('lists nobody for a bot with no rules, a bot that is not listed, or an invalid rule file', () => {
    expect(peersOf(rules, 'd')).toEqual([]);
    expect(peersOf(rules, 'stranger')).toEqual([]);
    expect(peersOf(rules, 'constructor')).toEqual([]);
    expect(peersOf({ ...rules, version: 2 }, 'a')).toEqual([]);
    expect(peersOf(undefined, 'a')).toEqual([]);
  });

  it('never lists a topic that evaluate() would block by rule', () => {
    for (const from of Object.keys(rules.bots)) {
      for (const peer of peersOf(rules, from)) {
        for (const topic of peer.topics) {
          const decision = evaluate(rules, { kind: 'message', from, to: peer.bot, topic, text: 'Hello.' });
          expect(decision.outcome, `${from} to ${peer.bot} on ${topic}`).not.toBe('block');
        }
      }
    }
  });
});
