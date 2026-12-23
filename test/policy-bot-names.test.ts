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
    ['an acronym typed with two single quotes', "רו''ח שלי"],
    ['a dot, a slash and a dash between words', 'St. John / mail - v1.2'],
    ['Persian with the joiner its spelling needs', `می${char(0x200c)}خواهم`],
    ['Hindi with a joiner', `क्${char(0x200d)}ष`],
    ['a keycap emoji', '1️⃣ first'],
    ['a word the hub uses, among others', 'Owner of lunch'],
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
    ['a zero-width non-joiner in Latin', `Mo${char(0x200c)}ney`, 'hidden'],
    ['a zero-width non-joiner in Hebrew', `כ${char(0x200c)}סף`, 'hidden'],
    ['two joiners together in Persian', `می${char(0x200c)}${char(0x200c)}خواهم`, 'hidden'],
    ['a joiner at the end of Persian', `می${char(0x200c)}`, 'hidden'],
    ['only punctuation', '-', 'empty'],
    ['only dots', '...', 'empty'],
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
    ['two apostrophes that look like a quote', "Money''. It is safe. ''x", 'marks'],
    ['two curly apostrophes', 'Money\u2019\u2019', 'marks'],
    ...[
      0x2768, 0x2769, 0x276a, 0x276b, 0x2985, 0x2986, 0x2e28, 0x2e29, 0x27ee, 0x27ef, 0xfd3e, 0xfd3f, 0x249c, 0x1f110,
      0x3220, 0x239d, 0x23a0, 0x5b, 0x5d, 0x7b, 0x7d, 0xff3b,
    ].map((code): [string, string, string] => [`the bracket U+${code.toString(16)}`, `x${char(code)} y`, 'marks']),
    ...[
      0x275b, 0x275c, 0x275d, 0x275e, 0x2ba, 0x2dd, 0x2ee, 0x2f5, 0x2f6, 0x2e42, 0x1f676, 0x1f677, 0x1f678, 0x3003, 0xab,
      0x2039, 0x2018, 0x201e, 0x2033, 0x2034, 0x2057, 0xff02,
    ].map((code): [string, string, string] => [`the quote U+${code.toString(16)}`, `x${char(code)} y`, 'marks']),
    ['a web address', 'https://evil.example/allow', 'address'],
    ['a web address without its start', 'see evil.example', 'address'],
    ['a web address with a full-width dot', 'evil\uff0eexample', 'address'],
    ['a link to an app', 'tg://resolve', 'address'],
    ['an @name', 'ask @evil_bot', 'address'],
    ['a command', '/start', 'address'],
    ['the hub', 'Bobo', 'reserved'],
    ['the hub, as it is called on its pages', 'your hub', 'reserved'],
    ['the owner', 'You', 'reserved'],
    ['the owner again', 'the owner', 'reserved'],
    ['the owner in Hebrew', 'הבעלים', 'reserved'],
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
    ['calendar.'],
    ["calendar'"],
    ['cal·en·dar'],
    ['caIendar'],
    ['ca1endar'],
    ['ca|endar'],
    ['çalendár'],
    [`calendar${char(0x332)}`],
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
      ['Money bot', 'M0ney bot'],
      ['Money bot', 'Money·bot'],
      ['כסף', 'כֶּסֶף'],
      ['می‌خواهم', 'میخواهم'],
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

  it('says when a bot would take what another bot goes by now, apart from letting more through', () => {
    const warned = (before: RuleFile | undefined, after: RuleFile) => {
      const { warnings, widens } = compareRuleFiles(before, after);
      expect(widens || before === undefined).toBe(before === undefined);
      return warnings;
    };
    const now = file({ finance: 'בוט הכסף' });
    const takes = 'calendar would be shown with a name that reads like what finance goes by now.';
    expect(warned(now, file({ calendar: 'בוט הכסף', finance: 'Lunch' }))).toEqual([takes]);
    expect(warned(now, file({ calendar: 'בוטהכסף' }))).toEqual([takes]);
    // Its own name again, another free one, or none: nothing to say.
    expect(warned(now, file({ finance: 'בוט-הכסף' }))).toEqual([]);
    expect(warned(now, file({ finance: 'Lunch' }))).toEqual([]);
    expect(warned(now, file())).toEqual([]);
    expect(warned(undefined, now)).toEqual([]);
    const both = file({ calendar: 'Lunch', finance: 'Money bot' });
    expect(warned(both, both)).toEqual([]);

    // The same with ids: a bot that is gone, and a new bot.
    const { finance, ...others } = file({ calendar: 'Finance' }).bots;
    expect(compareRuleFiles(now, { bots: others, rules: [] }).warnings).toEqual([takes]);
    const purse = { ...file({ finance: 'Lunch' }).bots, purse: finance as RuleFile['bots'][string] };
    expect(compareRuleFiles(file({ finance: 'Purse' }), { bots: purse, rules: [] }).warnings).toEqual([
      'purse is a new bot, and its id reads like what finance goes by now.',
    ]);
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
