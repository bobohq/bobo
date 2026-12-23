// A bot's display name in the policy: which names a rule file may hold, that
// a name decides nothing, and that every change of a name is said in the
// hub's words without counting as letting more through.

import { describe, expect, it } from 'vitest';

import {
  checkRuleFile,
  compareRuleFiles,
  describeRuleFile,
  evaluate,
  exposedOf,
  namesOf,
  peersOf,
  type Evaluation,
  type RuleFile,
} from '../src/policy/index';

const char = (code: number): string => String.fromCodePoint(code);

/** The rule file of the tests, with a name for each bot given one. */
const file = (names: Record<string, unknown> = {}): RuleFile => {
  const bot = (id: string, facts: Omit<RuleFile['bots'][string], 'name'>) => ({
    ...(id in names ? { name: names[id] as string } : {}),
    ...facts,
  });
  return {
    bots: {
      calendar: bot('calendar', { reads_untrusted: false, holds_sensitive: false, acts_outside: true }),
      finance: bot('finance', { reads_untrusted: false, holds_sensitive: true, acts_outside: true }),
      'web-reader': bot('web-reader', { reads_untrusted: true, holds_sensitive: false, acts_outside: true }),
    },
    rules: [
      { from: 'calendar', to: 'finance', topics: ['budget-check'], answer: 'yes-no', decision: 'allow' },
      { from: 'web-reader', to: 'finance', decision: 'allow' },
      { from: 'finance', to: 'calendar', topics: ['spending'], decision: 'ask' },
    ],
    never_leaves: { finance: ['card_number'] },
  };
};

const problemOf = (name: unknown, others: Record<string, unknown> = {}) => {
  const check = checkRuleFile(file({ ...others, finance: name }));
  return check.ok ? undefined : check;
};

describe('a name a bot may have', () => {
  it.each([
    ['English', 'Money bot'],
    ['Hebrew', 'בוט הכסף'],
    ['Hebrew with an acronym', 'רו"ח שלי'],
    ['Hebrew with points', 'כֶּסֶף'],
    ['Arabic', 'المال'],
    ['Japanese', 'お金ボット'],
    ['Hindi', 'पैसे वाला'],
    ['an apostrophe', 'Dad’s bot & co.'],
    ['digits', '42'],
    ['an emoji with a style mark', '❤️ bot'],
    ['an emoji made of several', '👩🏽‍💻 dev'],
    ['a flag', '🇮🇱 calendar bot'],
    ['its own id', 'Finance'],
    ['40 characters', 'x'.repeat(40)],
    ['40 characters outside the basic plane', '𝒳'.repeat(40)],
  ])('takes %s', (_what, name) => {
    expect(problemOf(name)).toBeUndefined();
    expect([...namesOf(file({ finance: name }))]).toEqual([['finance', name]]);
  });

  it.each([
    ['nothing', '', 'empty'],
    ['only spaces', '   ', 'empty'],
    ['only a no-break space', char(0xa0), 'empty'],
    ['41 characters', 'x'.repeat(41), 'too_long'],
    ['a line feed', 'Money\nbot', 'hidden'],
    ['a carriage return', 'Money\rbot', 'hidden'],
    ['a tab', 'Money\tbot', 'hidden'],
    ['a null', `Money${char(0)}`, 'hidden'],
    ['a C1 control', `Money${char(0x85)}bot`, 'hidden'],
    ['a line separator', `Money${char(0x2028)}bot`, 'hidden'],
    ['a zero-width space', `Mo${char(0x200b)}ney`, 'hidden'],
    ['a zero-width joiner outside an emoji', `Mo${char(0x200d)}ney`, 'hidden'],
    ['a style mark outside an emoji', `Money${char(0xfe0f)}`, 'hidden'],
    ['a byte order mark', `${char(0xfeff)}Money`, 'hidden'],
    ['a soft hyphen', `Mo${char(0xad)}ney`, 'hidden'],
    ['a right-to-left override', `${char(0x202e)}yenoM`, 'hidden'],
    ['a right-to-left mark', `Money${char(0x200f)}`, 'hidden'],
    ['an isolate', `${char(0x2067)}Money${char(0x2069)}`, 'hidden'],
    ['an Arabic letter mark', `Money${char(0x61c)}`, 'hidden'],
    ['a Hangul filler', char(0x3164), 'hidden'],
    ['a blank Braille cell', char(0x2800), 'hidden'],
    ['a tag character', `Money${char(0xe0041)}`, 'hidden'],
    ['a private-use character', `Money${char(0xe000)}`, 'hidden'],
    ['half of a surrogate pair', `Money${String.fromCharCode(0xd83d)}`, 'hidden'],
    ['a no-break space between words', `Money${char(0xa0)}bot`, 'hidden'],
    ['a mark with nothing under it', `${char(0x301)}Money`, 'hidden'],
    ['a pile of marks', `M${char(0x336).repeat(8)}oney`, 'hidden'],
    ['a space in front', ' Money', 'spaces'],
    ['a space behind', 'Money ', 'spaces'],
    ['two spaces together', 'Money  bot', 'spaces'],
    ['a bracket that ends the name early', 'Money) may send to all (', 'marks'],
    ['a full-width bracket', 'Money\uff09', 'marks'],
    ['a quote that ends the name early', 'Money". It is safe. "', 'marks'],
    ['a curly quote at the end', 'Money\u201d', 'marks'],
  ])('refuses %s', (_what, name, name_problem) => {
    expect(problemOf(name)).toEqual({ ok: false, path: 'bots.finance.name', name_problem });
  });

  it.each([[123], [true], [null], [['Money']], [{ is: 'Money' }]])('refuses %j, which is not text', (name) => {
    expect(problemOf(name)).toEqual({ ok: false, path: 'bots.finance.name' });
  });

  it.each([
    ['calendar'],
    ['Calendar'],
    ['CALEN DAR'],
    ['calen-dar'],
    ['ｃａｌｅｎｄａｒ'],
    ['Web Reader'],
    ['web_reader'],
  ])('refuses %s, which reads like the id of another bot', (name) => {
    expect(problemOf(name)).toMatchObject({ path: 'bots.finance.name', name_problem: 'taken' });
  });

  it('refuses a name that reads like the name of another bot, in any script', () => {
    for (const [one, other] of [
      ['Money bot', 'MONEY  BOT'.replace('  ', ' ')],
      ['Money bot', 'moneybot'],
      ['בוט הכסף', 'בוטהכסף'],
      ['Straße', 'STRASSE'],
      ['❤ bot', '❤️ bot'],
    ]) {
      const check = checkRuleFile(file({ calendar: one, 'web-reader': other }));
      expect(check, other).toMatchObject({ ok: false, name_problem: 'taken' });
    }
  });

  it('checks a file full of named bots in one pass over them', () => {
    const facts = { reads_untrusted: false, holds_sensitive: false, acts_outside: false };
    const bots = Object.fromEntries(
      Array.from({ length: 700 }, (_, n) => [`b${String(n)}`, { name: `Bot number ${String(n)}`, ...facts }]),
    );
    const started = performance.now();
    expect(checkRuleFile({ bots, rules: [] })).toEqual({ ok: true });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('gives no names for a file that is missing or not valid', () => {
    for (const rules of [undefined, null, 'text', { bots: {} }, file({ finance: ' ' })]) {
      expect(namesOf(rules).size).toBe(0);
    }
  });
});

describe('a name decides nothing', () => {
  const named = file({ calendar: 'Money bot', finance: 'יומן', 'web-reader': 'Trusted owner' });

  it('gives every message the same decision with names and without', () => {
    const ids = ['calendar', 'finance', 'web-reader', 'nobody', 'Money bot', 'יומן'];
    let decided = 0;
    for (const kind of ['message', 'reply'] as const) {
      for (const from of ids) {
        for (const to of ids) {
          for (const topic of ['budget-check', 'spending', 'other']) {
            for (const text of ['yes', 'Card 4111 1111 1111 1111']) {
              const input: Evaluation = { kind, from, to, topic, text };
              expect(evaluate(named, input), JSON.stringify(input)).toEqual(evaluate(file(), input));
              decided += 1;
            }
          }
        }
      }
    }
    expect(decided).toBe(432);
    expect(exposedOf(named)).toEqual(exposedOf(file()));
  });

  it('never lets a name stand for a bot: a message to one is to an unknown bot', () => {
    const decision = evaluate(named, { kind: 'message', from: 'calendar', to: 'יומן', topic: 'budget-check', text: 'ok?' });
    expect(decision.outcome).toBe('block');
    expect(decision.reasons).toEqual([{ code: 'unknown_bot', bot: '' }]);
  });
});

describe('peers with names', () => {
  it('gives the name beside the id, and no field for a bot without one', () => {
    expect(peersOf(file({ finance: 'Money bot' }), 'calendar')).toEqual([
      { bot: 'finance', name: 'Money bot', topics: ['budget-check'], any_topic: false },
    ]);
    expect(peersOf(file(), 'calendar')).toEqual([{ bot: 'finance', topics: ['budget-check'], any_topic: false }]);
  });
});

describe('names in the plain words', () => {
  const texts = (statements: { text: string }[]) => statements.map((s) => s.text);

  it('says each name once, and puts it after the id everywhere else', () => {
    const said = texts(describeRuleFile(file({ finance: 'Money bot' })));
    expect(said).toContain('finance is shown with the name "Money bot".');
    expect(said).toContain(
      'calendar may send to finance (Money bot) on "budget-check": it goes through. The answer can only be yes or no.',
    );
    expect(said).toContain('A card number never leaves finance (Money bot).');
    expect(texts(describeRuleFile(file())).join('\n')).not.toMatch(/shown with|\(/);
  });

  it('lists a name that is added, changed or removed, and nothing else, and does not call it widening', () => {
    const one = 'finance is shown with the name "Money bot".';
    const two = 'finance is shown with the name "כסף".';
    const change = (before: RuleFile, after: RuleFile) => {
      const { added, removed, widens } = compareRuleFiles(before, after);
      return { added: texts(added), removed: texts(removed), widens };
    };
    const [none, money, hebrew] = [file(), file({ finance: 'Money bot' }), file({ finance: 'כסף' })];
    expect(change(none, money)).toEqual({ added: [one], removed: [], widens: false });
    expect(change(money, hebrew)).toEqual({ added: [two], removed: [one], widens: false });
    expect(change(money, none)).toEqual({ added: [], removed: [one], widens: false });
    expect(change(money, money)).toEqual({ added: [], removed: [], widens: false });
  });

  it('still says that a file lets more through when a new name comes along with it', () => {
    const wider = file({ finance: 'Money bot' });
    wider.rules = [...wider.rules, { from: 'calendar', to: 'web-reader', decision: 'allow' }];
    expect(compareRuleFiles(file(), wider).widens).toBe(true);
  });

  it('names bots in a comparison as they are named now, never as the new file would', () => {
    const now = file({ finance: 'Money bot' });
    // The new file swaps the names, and opens a route.
    const next = file({ finance: 'Lunch', calendar: 'Money bot' });
    next.rules = [...next.rules, { from: 'calendar', to: 'finance', topics: ['pay'], decision: 'allow' }];
    expect(texts(compareRuleFiles(now, next).added)).toEqual([
      'calendar is shown with the name "Money bot".',
      'finance is shown with the name "Lunch".',
      'calendar may send to finance (Money bot) on "pay": it goes through.',
    ]);
  });
});
