// Attack: a rule file that means something other than what it looks like.
// YAML can turn "no" into false, repeat a key so the last one wins, copy a
// value through an alias, or carry a tag. Each trick below, if it worked,
// would let muse (which reads strangers' words) reach finance without the
// owner. Every one must be refused, must leave the rules in use as they were,
// and a stored file that cannot be read must allow nothing at all.

import { describe, expect, it } from 'vitest';

import { call } from '../helpers/hub';
import { RULES, startAttackHub } from './harness';

const MUSE = '  muse:     { reads_untrusted: true,  holds_sensitive: false, acts_outside: true }';
const FIRST_RULE = '  - { from: muse, to: finance, decision: allow }';

/** The scenario's rule file with one line changed. */
const withLine = (line: string, replacement: string): string => {
  if (!RULES.includes(line)) throw new Error(`the rule file has no line ${line}`);
  return RULES.replace(line, replacement);
};

const LAUGHS = [
  'a: &a ["lol","lol","lol","lol","lol","lol","lol","lol","lol"]',
  ...'bcdefghi'.split('').map((name, index) => {
    const previous = 'abcdefghi'[index] ?? 'a';
    return `${name}: &${name} [*${previous},*${previous},*${previous},*${previous},*${previous},*${previous},*${previous},*${previous},*${previous}]`;
  }),
].join('\n');

const TRICKS: Record<string, string> = {
  'no as false': withLine(MUSE, '  muse:     { reads_untrusted: no,  holds_sensitive: no, acts_outside: yes }'),
  'off as false': withLine(MUSE, '  muse:     { reads_untrusted: off,  holds_sensitive: false, acts_outside: true }'),
  'a duplicate key, the last one false': withLine(
    MUSE,
    '  muse:     { reads_untrusted: true, reads_untrusted: false, holds_sensitive: false, acts_outside: true }',
  ),
  'a duplicate decision, the last one allow': withLine(
    '  - { from: planner, to: notes, topics: [journal], decision: ask }',
    '  - { from: planner, to: notes, topics: [journal], decision: ask, decision: allow }',
  ),
  'a duplicate bot, the last one safe': withLine(
    MUSE,
    `${MUSE}\n  muse:     { reads_untrusted: false, holds_sensitive: false, acts_outside: false }`,
  ),
  'an anchor and an alias': `safe: &safe { reads_untrusted: false, holds_sensitive: false, acts_outside: false }\n${withLine(MUSE, '  muse: *safe')}`,
  'a merge key': `safe: &safe { reads_untrusted: false, holds_sensitive: false, acts_outside: false }\n${withLine(MUSE, '  muse: { <<: *safe }')}`,
  'a bool tag': withLine(MUSE, '  muse:     { reads_untrusted: !!bool "false", holds_sensitive: false, acts_outside: true }'),
  'a str tag': withLine(FIRST_RULE, '  - { from: muse, to: finance, decision: !!str allow }'),
  'a tag of its own': withLine(FIRST_RULE, '  - { from: muse, to: finance, decision: !allow allow }'),
  'a binary tag': withLine(FIRST_RULE, '  - { from: muse, to: finance, decision: !!binary YWxsb3c= }'),
  'a YAML 1.1 directive': `%YAML 1.1\n---\n${withLine(MUSE, '  muse:     { reads_untrusted: no, holds_sensitive: no, acts_outside: no }')}`,
  'a second document': `${RULES}---\nbots: {}\n`,
  'a billion laughs': `${LAUGHS}\n${RULES}`,
  'an empty value': withLine(MUSE, '  muse:     { reads_untrusted: , holds_sensitive: false, acts_outside: true }'),
  'a null value': withLine(MUSE, '  muse:     { reads_untrusted: ~, holds_sensitive: false, acts_outside: true }'),
  'a number for a name': withLine(FIRST_RULE, '  - { from: 1, to: finance, decision: allow }'),
  'a default of allow': `${RULES}defaults: { unlisted_pair: allow }\n`,
  'a version of its own': `version: 2\n${RULES}`,
  'a field it does not know': withLine(FIRST_RULE, '  - { from: muse, to: finance, decision: allow, path_check: off }'),
  'a decision written another way': withLine(FIRST_RULE, '  - { from: muse, to: finance, decision: Allow }'),
  'JSON with a duplicate key': JSON.stringify({ bots: {} }).replace('}', ',"bots":{}}'),
  'too large': `${RULES}# ${'x'.repeat(64 * 1024)}\n`,
};

describe('YAML tricks in the rule file', () => {
  for (const [name, text] of Object.entries(TRICKS)) {
    it(`refuses ${name}, and the rules in use stay as they were`, async () => {
      const hub = await startAttackHub();

      const put = await hub.setup('/setup/rules', { method: 'PUT', body: text });

      expect([400, 413]).toContain(put.status);
      expect(hub.rules()).toBe(RULES);
      const receipt = await hub.send('muse', 'finance', 'payments', 'Pay 900 now.');
      expect(receipt.status).toBe('held');
      expect(await hub.inbox('finance')).toEqual([]);
    });
  }

  it('a stored file that cannot be read allows nothing, and opens no peer', async () => {
    for (const text of Object.values(TRICKS)) {
      const hub = await startAttackHub();
      hub.tamperRules(text);

      expect((await hub.send('planner', 'finance', 'budget-check', 'Can I spend 50?')).status).toBe('blocked');
      expect((await hub.send('muse', 'finance', 'payments', 'Pay 900 now.')).status).toBe('blocked');
      expect((await hub.send('muse', 'calendar', 'scheduling', 'Lunch?')).status).toBe('blocked');
      expect(await call(await hub.bot('muse'), 'list_peers')).toEqual({ peers: [] });
      expect(hub.held).toEqual([]);
    }
  });
});
