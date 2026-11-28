// The rule-file loader. The file is the owner's, but it is read as untrusted
// input: only a small part of YAML is taken, and everything else is a problem
// with a place, never a guess. Nothing here may be loosened to make a file
// load: a rule that is read differently from how it was written is a hole.

import { describe, expect, it } from 'vitest';

import { MAX_RULE_FILE_BYTES, parseRuleFile, type RuleFileProblem } from '../src/hub/index';
import { checkRuleFile, evaluate } from '../src/policy/index';

const FACTS = '{ reads_untrusted: false, holds_sensitive: false, acts_outside: false }';
const BOTS = `bots:\n  a: ${FACTS}\n  b: ${FACTS}\n`;
/** One rule from a to b, with lines of the caller's choosing in place of the usual ones. */
const rule = (...lines: string[]): string =>
  `${BOTS}rules:\n  - ${lines.join('\n    ')}\n`;
const GOOD = rule('from: a', 'to: b', 'topics: [scheduling]', 'decision: allow');

/** The problem with a text that must not load. */
const problemIn = (text: string): RuleFileProblem => {
  const result = parseRuleFile(text);
  if (result.ok) throw new Error('expected a problem, but the file loaded');
  return result.problem;
};

/** The rules of a text that must load. */
const rulesIn = (text: string): unknown => {
  const result = parseRuleFile(text);
  if (!result.ok) throw new Error(`expected rules, got: ${result.problem.message}`);
  return result.rules;
};

describe('a rule file that loads', () => {
  it('comes out as the same plain data the policy takes', () => {
    expect(rulesIn(GOOD)).toEqual({
      bots: {
        a: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
        b: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
      },
      rules: [{ from: 'a', to: 'b', topics: ['scheduling'], decision: 'allow' }],
    });
  });

  it('has passed checkRuleFile, and the policy decides with it', () => {
    const rules = rulesIn(GOOD);
    expect(checkRuleFile(rules)).toEqual({ ok: true });
    const message = { kind: 'message', from: 'a', to: 'b', text: 'hi' } as const;
    expect(evaluate(rules, { ...message, topic: 'scheduling' }).outcome).toBe('allow');
    expect(evaluate(rules, { ...message, topic: 'gossip' }).outcome).toBe('block');
  });

  it('may use comments, quotes, block style, a leading --- and Windows line ends', () => {
    const text = [
      '# my rules',
      '---',
      'bots:',
      '  "a":',
      '    reads_untrusted: false   # a comment',
      '    holds_sensitive: false',
      '    acts_outside: false',
      `  'b': ${FACTS}`,
      'rules:',
      '  - from:',
      '      - a',
      '    to: "b"',
      '    decision: allow',
      '',
    ].join('\r\n');
    expect(rulesIn(text)).toEqual(rulesIn(rule('from: [a]', 'to: b', 'decision: allow')));
  });

  it('may be written as JSON, tabs and all, because JSON is YAML', () => {
    const json = JSON.stringify(rulesIn(GOOD), null, '\t');
    expect(rulesIn(json)).toEqual(rulesIn(GOOD));
  });

  it('holds nothing but mappings, lists, text, true or false, and numbers', () => {
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(walk);
        return;
      }
      if (typeof value === 'object' && value !== null) {
        expect(Object.getPrototypeOf(value)).toBeNull();
        Object.values(value).forEach(walk);
        return;
      }
      expect(['string', 'boolean', 'number']).toContain(typeof value);
    };
    walk(rulesIn(`version: 1\n${GOOD}`));
  });
});

describe('words that older YAML read as true or false', () => {
  it('are text: an answer shape is yes-no, and a bot or a topic may be named no', () => {
    const text = `bots:\n  no: ${FACTS}\n  yes: ${FACTS}\n  on: ${FACTS}\n  off: ${FACTS}\n  y: ${FACTS}\n  n: ${FACTS}\nrules:\n  - { from: no, to: [yes, on, off, y, n], topics: [no, off], answer: yes-no, decision: allow }\n`;
    const rules = rulesIn(text) as { bots: object; rules: unknown[] };
    expect(Object.keys(rules.bots)).toEqual(['no', 'yes', 'on', 'off', 'y', 'n']);
    expect(rules.rules[0]).toEqual({
      from: 'no',
      to: ['yes', 'on', 'off', 'y', 'n'],
      topics: ['no', 'off'],
      answer: 'yes-no',
      decision: 'allow',
    });
  });

  it.each(['yes', 'no', 'on', 'off', 'Yes', 'NO', 'y', 'n'])(
    'are never a risk fact: reads_untrusted: %s is a problem, not a guess',
    (word) => {
      const problem = problemIn(
        `bots:\n  a: { reads_untrusted: ${word}, holds_sensitive: false, acts_outside: false }\nrules: []\n`,
      );
      expect(problem).toMatchObject({ kind: 'schema', path: 'bots.a.reads_untrusted', line: 2 });
      expect(problem.message).toContain(`read as the text "${word}"`);
    },
  );

  it('cannot be turned back on by the file: a %YAML 1.1 line is refused', () => {
    const problem = problemIn(`%YAML 1.1\n---\n${GOOD}`);
    expect(problem).toMatchObject({ kind: 'unsupported', line: 1, column: 1 });
    expect(problem.message).toContain('Directives');
  });

  it('true and false are still true and false, and only in lowercase or the usual capitals', () => {
    const facts = (value: string): string =>
      `bots:\n  a: { reads_untrusted: ${value}, holds_sensitive: false, acts_outside: false }\nrules: []\n`;
    expect(rulesIn(facts('true'))).toMatchObject({ bots: { a: { reads_untrusted: true } } });
    expect(rulesIn(facts('false'))).toMatchObject({ bots: { a: { reads_untrusted: false } } });
    expect(problemIn(facts('"true"')).path).toBe('bots.a.reads_untrusted');
    expect(problemIn(facts('tRuE')).path).toBe('bots.a.reads_untrusted');
  });
});

describe('numbers and other values where a name belongs', () => {
  it.each([
    ['a bot id', rule('from: 123', 'to: b', 'decision: allow'), 'rules.0.from', 5, '123'],
    ['a bot id in a list', rule('from: a', 'to: [b, 7]', 'decision: allow'), 'rules.0.to.1', 6, '7'],
    [
      'a topic',
      rule('from: a', 'to: b', 'topics: [scheduling, 2026]', 'decision: allow'),
      'rules.0.topics.1',
      7,
      '2026',
    ],
    ['a hex number', rule('from: 0x1F', 'to: b', 'decision: allow'), 'rules.0.from', 5, '0x1F'],
    ['true', rule('from: a', 'to: true', 'decision: allow'), 'rules.0.to', 6, 'true'],
  ])('an unquoted number or true as %s is a problem that says how it was read', (_what, text, path, line, written) => {
    const problem = problemIn(text);
    expect(problem).toMatchObject({ kind: 'schema', path, line });
    expect(problem.message).toContain(`It is written ${written}, read as`);
    expect(problem.message).toContain('In quotes it would be text');
  });

  it('a quoted number is text, and still not a name: ids and topics start with a letter', () => {
    expect(problemIn(rule('from: "123"', 'to: b', 'decision: allow')).path).toBe('rules.0.from');
  });

  it.each([
    ['null', 'null'],
    ['~', '~'],
    ['nothing', ''],
  ])('an empty value written as %s is refused where it stands', (_what, written) => {
    const problem = problemIn(rule('from: a', 'to: b', `topics: ${written}`, 'decision: allow'));
    expect(problem).toMatchObject({ kind: 'unsupported', line: 7, column: 5 });
    expect(problem.message).toContain('"topics" has no value');
  });

  it('an empty value in a list is refused', () => {
    const problem = problemIn(rule('from: a', 'to: [b, null]', 'decision: allow'));
    expect(problem).toMatchObject({ kind: 'unsupported', line: 6 });
  });

  it.each(['.inf', '-.inf', '.nan'])('%s is not a number here', (written) => {
    expect(problemIn(`version: ${written}\n${GOOD}`)).toMatchObject({ kind: 'unsupported', line: 1 });
  });
});

describe('keys', () => {
  it.each([
    ['a number', '123', 'a number'],
    ['a decimal', '1.5', 'a number'],
    ['true', 'true', 'true or false'],
    ['null', 'null', 'nothing (null)'],
    ['~', '~', 'nothing (null)'],
  ])('a bot named with %s is refused, not renamed', (_what, key, readAs) => {
    const problem = problemIn(`bots:\n  ${key}: ${FACTS}\nrules: []\n`);
    expect(problem).toMatchObject({ kind: 'unsupported', line: 2, column: 3 });
    expect(problem.message).toContain(`"${key}" is read as ${readAs}`);
  });

  it('a quoted key is text, whatever it looks like', () => {
    expect(problemIn(`bots:\n  "123": ${FACTS}\nrules: []\n`)).toMatchObject({
      kind: 'schema',
      path: 'bots.123',
    });
    expect(rulesIn(`bots:\n  "true": ${FACTS}\nrules: []\n`)).toMatchObject({ bots: { true: {} } });
  });

  it.each([
    ['a list', `[a, b]: ${FACTS}`],
    ['a mapping', `? { a: 1 }\n  : ${FACTS}`],
    ['nothing', `: ${FACTS}`],
  ])('a key that is %s is refused', (_what, entry) => {
    expect(problemIn(`bots:\n  ${entry}\nrules: []\n`)).toMatchObject({
      kind: 'unsupported',
      line: 2,
    });
  });

  it.each([
    ['at the top', `${GOOD}rules: []\n`, 9],
    ['among the bots', `bots:\n  a: ${FACTS}\n  a: ${FACTS}\nrules: []\n`, 3],
    [
      'quoted one way and not the other',
      `bots:\n  a: ${FACTS}\n  "a": { reads_untrusted: true, holds_sensitive: true, acts_outside: true }\nrules: []\n`,
      3,
    ],
    ['in a rule', rule('from: a', 'to: b', 'decision: block', 'decision: allow'), 8],
    ['in braces', `bots: { a: ${FACTS}, a: ${FACTS} }\nrules: []\n`, 1],
    ['in JSON', '{"bots": {}, "rules": [], "rules": []}', 1],
  ])('a key written twice %s is a problem: the last one does not win', (_what, text, line) => {
    const problem = problemIn(text);
    expect(problem).toMatchObject({ kind: 'syntax', line });
    expect(problem.message).toContain('written twice');
  });

  it('__proto__ and constructor are keys like any other and reach nothing inherited', () => {
    expect(problemIn(`${GOOD}__proto__: { polluted: true }\n`)).toMatchObject({
      kind: 'schema',
      path: '__proto__',
    });
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

    const rules = rulesIn(`bots:\n  constructor: ${FACTS}\nrules: []\n`) as { bots: object };
    expect(Object.keys(rules.bots)).toEqual(['constructor']);
    expect(Object.getPrototypeOf(rules.bots)).toBeNull();
  });
});

describe('parts of YAML a rule file may not use', () => {
  it.each([
    ['!!str on a value', rule('from: !!str a', 'to: b', 'decision: allow'), 5],
    ['!!binary', rule('from: !!binary YQ==', 'to: b', 'decision: allow'), 5],
    ['!!timestamp', `version: !!timestamp 2026-12-15\n${GOOD}`, 1],
    ["a tag of the file's own", rule('from: !bot a', 'to: b', 'decision: allow'), 5],
    ['a bare !', rule('from: ! a', 'to: b', 'decision: allow'), 5],
    ['a tag written in full', rule('from: !<tag:yaml.org,2002:str> a', 'to: b', 'decision: allow'), 5],
    ['a tag on a list', `${BOTS}rules: !!seq []\n`, 4],
    ['a tag on a mapping', `bots:\n  a: !!map ${FACTS}\nrules: []\n`, 2],
    ['!!set', `bots:\n  a: ${FACTS}\nrules: !!set { a, b }\n`, 3],
    ['a tag on a key', `${BOTS}!!str rules: []\n`, 4],
    ['a tag on the whole file', `!!map\n${GOOD}`, 2],
  ])('a tag is refused: %s', (_what, text, line) => {
    const problem = problemIn(text);
    expect(problem).toMatchObject({ kind: 'unsupported', line });
    expect(problem.message).toContain('Tags');
  });

  it.each([
    ['an anchor on a value', rule('from: &who a', 'to: b', 'decision: allow'), 5],
    ['an anchor on a rule', rule('&first', '  from: a', '  to: b', '  decision: allow'), 6],
    ['an anchor on a key', `${BOTS}&r rules: []\n`, 4],
    ['an anchor on the whole file', `&all\n${GOOD}`, 2],
    ['an anchor and its alias', rule('from: &who a', 'to: *who', 'decision: allow'), 5],
    [
      'a merge of an anchored mapping',
      `${BOTS}rules:\n  - &base { from: a, to: b, decision: block }\n  - { <<: *base, decision: allow }\n`,
      5,
    ],
  ])('anchors and aliases are refused: %s', (_what, text, line) => {
    const problem = problemIn(text);
    expect(problem).toMatchObject({ kind: 'unsupported', line });
    expect(problem.message).toContain('Anchors (&name) and aliases (*name)');
  });

  it('an alias with no anchor is a problem too', () => {
    expect(problemIn(rule('from: a', 'to: *who', 'decision: allow'))).toMatchObject({ line: 6 });
  });

  it('a merge key is refused even with nothing to merge from', () => {
    const problem = problemIn(
      `${BOTS}rules:\n  - { <<: { from: a, to: b }, decision: allow }\n`,
    );
    expect(problem).toMatchObject({ kind: 'unsupported', line: 5 });
    expect(problem.message).toContain('Merge keys');
  });

  it('an alias bomb is refused at its first anchor and never expanded', () => {
    const levels = Array.from({ length: 30 }, (_, n) => {
      const previous = `*l${String(n - 1)}`;
      return `l${String(n)}: &l${String(n)} [${n === 0 ? 'x' : Array(9).fill(previous).join(', ')}]`;
    });
    const started = performance.now();
    const problem = problemIn(`${levels.join('\n')}\n${GOOD}`);
    expect(problem).toMatchObject({ kind: 'unsupported', line: 1 });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    ['a second document', `${GOOD}---\n${GOOD}`, 9],
    ['a second, empty document', `${GOOD}---\n`, 9],
    ['more after the end mark', `${GOOD}...\nextra: 1\n`, 10],
  ])('one document only: %s is refused', (_what, text, line) => {
    const problem = problemIn(text);
    expect(problem).toMatchObject({ kind: 'unsupported', line, column: 1 });
    expect(problem.message).toContain('more than one document');
  });

  it.each(['%YAML 1.2', '%TAG !e! tag:example.com,2000:', '%FOO bar'])(
    'a directive is refused: %s',
    (directive) => {
      expect(problemIn(`${directive}\n---\n${GOOD}`)).toMatchObject({
        kind: 'unsupported',
        line: 1,
      });
    },
  );
});

describe('size and depth', () => {
  it('a file over the limit is refused before it is read', () => {
    const padding = '#'.repeat(MAX_RULE_FILE_BYTES - GOOD.length);
    expect(rulesIn(GOOD + padding)).toEqual(rulesIn(GOOD));
    const problem = problemIn(`${GOOD}${padding}#`);
    expect(problem.line).toBeUndefined();
    expect(problem.kind).toBe('too_large');
    expect(problem.message).toContain('64 KiB');
  });

  it('the limit counts bytes, not characters', () => {
    const comment = `# ${'é'.repeat(MAX_RULE_FILE_BYTES / 2)}\n`;
    expect(comment.length).toBeLessThan(MAX_RULE_FILE_BYTES);
    expect(problemIn(`${GOOD}${comment}`).kind).toBe('too_large');
  });

  it.each([
    ['lists', (n: number) => '['.repeat(n) + ']'.repeat(n)],
    ['lists left open', (n: number) => '['.repeat(n)],
    ['mappings', (n: number) => '{a: '.repeat(n) + '1' + '}'.repeat(n)],
    ['dashes', (n: number) => `${'- '.repeat(n)}x`],
  ])('deep nesting of %s is refused, at 11 levels and at 10,000', (_what, nested) => {
    for (const levels of [11, 10_000]) {
      const problem = problemIn(`${BOTS}rules:\n  ${nested(levels)}\n`);
      expect(problem.kind).toBe('unsupported');
      expect(problem.message).toContain('nested more than 10 deep');
    }
  });

  it('nesting within the limit is read, and is then only a schema problem', () => {
    expect(problemIn(`${BOTS}rules: [[[[[[x]]]]]]\n`)).toMatchObject({
      kind: 'schema',
      path: 'rules.0',
    });
  });
});

describe('a problem says where it is', () => {
  it.each([
    ['a tab as indentation', 'bots:\n\ta: 1\n', 2, 1, 'tab'],
    ['a list that is not closed', rule('from: [a, b', 'to: b', 'decision: allow'), 6, 5, ']'],
    ['a quote that is not closed', rule('from: "a', 'to: b', 'decision: allow'), 8, undefined, 'quote'],
    ['two keys on one line', 'bots: rules: []\n', 1, undefined, ''],
    ['bad indentation', `bots:\n  a: ${FACTS}\n b: ${FACTS}\nrules: []\n`, 3, undefined, ''],
  ])('a syntax error has a line and a column: %s', (_what, text, line, column, word) => {
    const problem = problemIn(text);
    expect(problem).toMatchObject({ kind: 'syntax', line });
    if (column !== undefined) expect(problem.column).toBe(column);
    expect(problem.column).toBeGreaterThan(0);
    expect(problem.message).toMatch(new RegExp(`^Line ${String(line)}, column \\d+: `));
    expect(problem.message).toContain(word);
    expect(problem.path).toBeUndefined();
  });

  it.each([
    ['an unknown bot', rule('from: a', 'to: c', 'decision: allow'), 'rules.0.to', 6, 5],
    ['a misspelt field', rule('from: a', 'to: b', 'decison: allow'), 'rules.0.decison', 7, 5],
    ['a missing field', rule('from: a', 'to: b'), 'rules.0.decision', 5, 5],
    [
      'a missing risk fact',
      'bots:\n  a: { reads_untrusted: false, holds_sensitive: false }\nrules: []\n',
      'bots.a.acts_outside',
      2,
      3,
    ],
    ['no rules at all', BOTS, 'rules', 1, 1],
    ['an unknown detector', `${GOOD}never_leaves:\n  a: [card_number, secrets]\n`, 'never_leaves.a.1', 10, 20],
    ['a version from the future', `${GOOD}version: 2\n`, 'version', 9, 1],
    ['a bot id with a dot in it', `bots:\n  a.b: ${FACTS}\nrules: []\n`, 'bots.a.b', 2, 3],
    ['a second rule', `${GOOD}  - from: b\n    to: a\n    decision: maybe\n`, 'rules.1.decision', 11, 5],
  ])('a schema problem has the field path, and its line: %s', (_what, text, path, line, column) => {
    const problem = problemIn(text);
    expect(problem).toMatchObject({ kind: 'schema', path, line, column });
    expect(problem.message).toContain(`"${path}" is missing or not valid`);
  });

  it.each([
    ['empty', ''],
    ['only a comment', '# nothing yet\n'],
    ['only ---', '---\n'],
    ['only spaces', '  \n\n'],
  ])('a file that is %s is a problem', (_what, text) => {
    expect(problemIn(text).message).toContain('The rule file is empty');
  });

  it.each([
    ['one word', 'hello\n'],
    ['a list', '- a\n- b\n'],
    ['a number', '42\n'],
  ])('a file that is %s is not a rule file', (_what, text) => {
    expect(problemIn(text)).toMatchObject({ kind: 'schema', path: '', line: 1 });
  });

  it('the problem holds a short piece of the file at most', () => {
    const long = 'x'.repeat(500);
    expect(problemIn(`${GOOD}${long}: 1\n`).message.length).toBeLessThan(200);
    expect(problemIn(`bots:\n  ${'9'.repeat(500)}: ${FACTS}\nrules: []\n`).message.length).toBeLessThan(200);
  });

  it('never throws, whatever it is given', () => {
    const odd = [
      '\u0000',
      '\uFFFE',
      '{',
      '}',
      ']',
      '"',
      "'",
      '&',
      '*',
      '!',
      '%',
      '? ',
      ': ',
      '- ',
      '|',
      '>',
      '@',
      '`',
      '---',
      '...',
      '\t',
      '\r',
      '\uD800',
      '\u2028',
      '{a: [}',
      'a: |\n',
      'a: >-\n  x\n y\n',
    ];
    for (const piece of odd) {
      for (const text of [piece, `${GOOD}${piece}\n`, `${piece}\n${GOOD}`, `${BOTS}rules: ${piece}`]) {
        expect(() => parseRuleFile(text)).not.toThrow();
        const result = parseRuleFile(text);
        if (result.ok) expect(checkRuleFile(result.rules)).toEqual({ ok: true });
        else expect(result.problem.message).not.toBe('');
      }
    }
    expect(parseRuleFile(undefined as unknown as string).ok).toBe(false);
    expect(parseRuleFile({} as unknown as string).ok).toBe(false);
  });

  it('a file that starts with a byte-order mark loads', () => {
    expect(rulesIn(`\uFEFF${GOOD}`)).toEqual(rulesIn(GOOD));
  });
});
