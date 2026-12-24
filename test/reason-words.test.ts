import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reasonInWords, reasonsInWords, whatToWeigh } from '../src/hub/approval-page';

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
    const passed = { code: 'passed_on', what: 'private_data', source: 'money-bot', from: 'money-bot', to: 'assistant' };
    expect(reasonInWords(passed)).toBe('Private data of money-bot can reach assistant without your OK.');
    expect(reasonInWords({ ...passed, from: 'clerk' }, 'ask', new Map([['money-bot', 'Savings']]))).toBe(
      'Private data of money-bot (Savings) can reach assistant through clerk without your OK.',
    );
    expect(reasonInWords({ ...passed, what: 'strangers_words', source: 'inbox', from: 'notes' })).toBe(
      'What inbox reads from strangers can reach assistant through notes without your OK.',
    );
    expect(reasonInWords({ ...passed, what: '<b>', source: '<i>x</i>', from: '<i>x</i>', to: 7 })).toBe(
      'Something risky from another bot can reach another bot without your OK.',
    );
  });

  it('does not tell the owner that two bots have what only others can pass on to them', () => {
    const together = 'Together, these two bots read what strangers write, hold sensitive data and can act outside your hub, so it waits for your yes.';
    expect(reasonsInWords([{ code: 'path_check' }])).toEqual([together]);
    const chain = reasonsInWords([
      { code: 'rule', rule: 0 },
      { code: 'path_check' },
      { code: 'passed_on', what: 'private_data', source: 'money', from: 'clerk', to: 'assistant' },
    ]);
    expect(chain).toEqual([
      'It matched rule 1 of your rule file.',
      'With what your other bots can pass on, these two bots read what strangers write, hold sensitive data and can act outside your hub, so it waits for your yes.',
      'Private data of money can reach assistant through clerk without your OK.',
    ]);
  });

  it('places only numbers and plain names in the words', () => {
    expect(reasonInWords({ code: 'rate_limited', limit: 30, window_seconds: 60 })).toBe(
      'The bot sent more than 30 in 60 seconds.',
    );
    expect(reasonInWords({ code: 'rate_limited', limit: '<b>', window_seconds: 60 })).toBe(
      'The bot sent too many in a short time.',
    );
    expect(reasonInWords({ code: 'unknown_bot', bot: 'my-calendar' })).toBe('This hub has no bot named my-calendar.');
    expect(reasonInWords({ code: 'unknown_bot', bot: 'Muse Bot' })).toBe('It names a bot this hub does not have.');
    expect(reasonInWords({ code: 'answer_shape', rule: 2 })).toBe(
      'The answer did not fit the shape rule 3 of your rule file allows.',
    );
  });
});

describe('what the owner weighs, for a message the path check holds', () => {
  const path = { code: 'path_check' };
  const data = { code: 'passed_on', what: 'private_data', source: 'money-bot', from: 'clerk', to: 'assistant' };

  it('says what allowing it does, by the names the owner gave', () => {
    expect(whatToWeigh([{ code: 'rule', rule: 0 }, path], 'inbox', new Map([['inbox', 'Mail']]))).toEqual([
      'Once you allow it, inbox (Mail) has this text and may pass it on. Allow it only if that is fine.',
    ]);
  });

  it('says so when the data is with the receiver already, and it is the words that are held', () => {
    // Here the text that waits need not hold anything private, so "is this text fine?" is the wrong question.
    expect(whatToWeigh([path, { ...data, to: 'poster' }], 'poster')[0]).toBe(
      'poster may already have that private data, and it can act outside your hub. If you allow this, a stranger may be the one who tells it what to do.',
    );
  });

  it('says which rules to set to ask, so that it comes up less', () => {
    expect(whatToWeigh([path, data], 'inbox')).toEqual([
      'Once you allow it, inbox has this text and may pass it on. Allow it only if that is fine.',
      'If this comes up often, set the rules between clerk and assistant to ask. Then private data does not get to assistant that way without you.',
    ]);
    const words = { ...data, what: 'strangers_words', source: 'web', from: 'web' };
    expect(whatToWeigh([path, words], 'inbox')[1]).toBe(
      "If this comes up often, set the rules between web and assistant to ask. Then strangers' words do not get to assistant that way without you.",
    );
  });

  it('says nothing where a rule of the owner asks, and never repeats what is not a bot id', () => {
    expect(whatToWeigh([{ code: 'rule', rule: 0 }], 'inbox')).toEqual([]);
    expect(whatToWeigh([path, { ...data, from: '<i>x</i>' }], 'inbox').join(' ')).not.toContain('<i>');
  });
});
