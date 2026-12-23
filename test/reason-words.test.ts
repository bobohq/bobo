import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reasonInWords } from '../src/hub/approval-page';

// Every reason code the hub or the policy can make, read from the source, so a
// new code without words fails here instead of reaching the owner as a code.
// The owner's own answers to a held message are worded by the log page itself.
const ANSWERS = ['expired', 'owner_allowed', 'owner_denied'];
function codesInSource(): string[] {
  const found = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) {
        for (const match of readFileSync(path, 'utf8').matchAll(/code: '([a-z_]+)'/g)) found.add(match[1] ?? '');
      }
    }
  };
  walk(join(import.meta.dirname, '..', 'src'));
  found.delete('');
  for (const answer of ANSWERS) found.delete(answer);
  return [...found].sort();
}

describe('reasons in words', () => {
  it('finds the codes it checks', () => {
    expect(codesInSource()).toEqual(expect.arrayContaining(['never_leaves', 'rate_limited', 'error', 'unknown_bot']));
  });

  it.each(codesInSource())('gives %s words of its own, never the code', (code) => {
    const words = reasonInWords({ code });
    expect(words).not.toMatch(/^Reason: /);
    expect(words).not.toBe('Another reason.');
  });

  it('says what a content check found, and whose it is', () => {
    expect(reasonInWords({ code: 'never_leaves', bot: 'muse', detector: 'card_number' })).toBe(
      'It carried a card number, which your rule file says never leaves muse.',
    );
    expect(reasonInWords({ code: 'never_leaves', bot: '<b>x</b>', detector: '<i>' })).toBe(
      'It carried data, which your rule file says never leaves the sender.',
    );
  });

  it('says which bot can pass what on, by the names the owner gave them', () => {
    const passed = { code: 'passed_on', what: 'private_data', from: 'money-bot', to: 'assistant' };
    expect(reasonInWords(passed)).toBe('Private data can reach assistant: money-bot can pass it on without asking you.');
    expect(reasonInWords(passed, 'ask', new Map([['money-bot', 'Savings']]))).toBe(
      'Private data can reach assistant: money-bot (Savings) can pass it on without asking you.',
    );
    expect(reasonInWords({ ...passed, what: 'strangers_words', from: 'inbox' })).toBe(
      'What strangers write can reach assistant: inbox can pass it on without asking you.',
    );
    expect(reasonInWords({ ...passed, what: '<b>', from: '<i>x</i>', to: 7 })).toBe(
      'Something risky can reach another bot: another bot can pass it on without asking you.',
    );
  });

  it('places only numbers and plain names in the words', () => {
    expect(reasonInWords({ code: 'rate_limited', limit: 30, window_seconds: 60 })).toBe(
      'The bot sent more than 30 in 60 seconds.',
    );
    expect(reasonInWords({ code: 'rate_limited', limit: '<b>', window_seconds: 60 })).toBe(
      'The bot sent too many in a short time.',
    );
    expect(reasonInWords({ code: 'unknown_bot', bot: 'Muse Bot' })).toBe('It names a bot this hub does not have.');
    expect(reasonInWords({ code: 'answer_shape', rule: 2 })).toBe(
      'The answer did not fit the shape rule 3 of your rule file allows.',
    );
  });
});
