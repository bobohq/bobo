// Syntax colour for the code on a docs page, done by the build.
//
// highlight() returns the same text with <span class="t-..."> around the parts
// that have a colour, and nothing else: taking the tags out gives the text back
// character for character. Copying and the tests rely on that.
//
// The colours say what a word is in its language. They never say what bobo
// decides: allow, ask and block are plain values and look the same.
//
//   t-c comment   t-k a key, a field or an option   t-s text in quotes
//   t-v a variable, a number, true or false, or a part to replace, such as <key>
//   t-f the command, or the function called         t-p punctuation

import { escapeHtml } from './markup.ts';

export const LANGUAGES = ['sh', 'powershell', 'yaml', 'json', 'toml', 'typescript', 'python', 'text', 'output'] as const;
export type Language = (typeof LANGUAGES)[number];

type Kind = 'c' | 'k' | 's' | 'v' | 'f' | 'p';
type Token = readonly [kind: Kind | undefined, text: string];
/** What a piece of text is. A rule with parts looks inside what it matched: a variable in quotes. */
type Rule = readonly [kind: Kind | undefined, pattern: RegExp, parts?: readonly Rule[]];

const DOUBLE_QUOTED = /"(?:[^"\\\n]|\\.)*"/y;
const SINGLE_QUOTED = /'[^'\n]*'/y;
/** A part the reader replaces: <bot-id>, <your-subdomain>. */
const TO_REPLACE: Rule = ['v', /<[a-z][a-z -]*>/y];
const HASH_COMMENT: Rule = ['c', /(?<![^\s])#[^\n]*/y];
const NUMBER: Rule = ['v', /(?<![\w.-])-?\d+(?:\.\d+)?(?![\w.:-])/y];
const LITERAL: Rule = ['v', /(?<![\w-])(?:true|false|null)(?![\w-])/y];
const PUNCTUATION: Rule = ['p', /[{}[\](),:;=|]/y];

const SH_VARIABLE: Rule = ['v', /\$(?:\w+|\{\w+\})/y];
const PS_VARIABLE: Rule = ['v', /\$(?:env:)?\w+/y];
/** A word on its own that starts a command: first on a line, after a pipe, a semicolon or "(", or after NAME=value. */
const COMMAND = /(?<=(?:^|\n|[|;]\s*|\$\()(?:[A-Z_]+=[^\s(]+ )*)[A-Za-z][\w.-]*(?=[\s)]|$)/y;

const RULES: Record<Language, readonly Rule[]> = {
  sh: [
    HASH_COMMENT,
    ['s', DOUBLE_QUOTED, [SH_VARIABLE, TO_REPLACE]],
    ['s', SINGLE_QUOTED],
    ['v', /(?<![^\s])[A-Z_]+(?==)/y],
    SH_VARIABLE,
    TO_REPLACE,
    ['f', COMMAND],
    ['k', /(?<=\s)--?[A-Za-z][\w-]*/y],
    ['p', /[|\\]/y],
  ],
  powershell: [
    HASH_COMMENT,
    ['s', DOUBLE_QUOTED, [PS_VARIABLE, TO_REPLACE]],
    ['s', SINGLE_QUOTED],
    PS_VARIABLE,
    TO_REPLACE,
    ['f', COMMAND],
    ['k', /(?<=\s)--?[A-Za-z][\w-]*/y],
    ['p', /[|`;{}@]/y],
  ],
  yaml: [
    HASH_COMMENT,
    ['s', DOUBLE_QUOTED],
    ['s', SINGLE_QUOTED],
    ['k', /[A-Za-z_][\w-]*(?=:(?:\s|$))/y],
    [undefined, /[A-Za-z_][\w-]+(?![\w-])(?<!true|false|null)/y],
    LITERAL,
    NUMBER,
    PUNCTUATION,
  ],
  json: [['k', /"(?:[^"\\\n]|\\.)*"(?=\s*:)/y], ['s', DOUBLE_QUOTED, [['v', /\$\{[\w:]+\}/y], TO_REPLACE]], LITERAL, NUMBER, PUNCTUATION],
  toml: [
    HASH_COMMENT,
    ['f', /(?<=^|\n)\[[^\]\n]+\]/y],
    ['k', /(?<=^|\n)[\w-]+(?=\s*=)/y],
    ['s', DOUBLE_QUOTED, [TO_REPLACE]],
    LITERAL,
    NUMBER,
    PUNCTUATION,
  ],
  typescript: [
    ['s', DOUBLE_QUOTED],
    ['s', /`[^`]*`/y, [['v', /\$\{[^}]+\}/y]]],
    ['k', /[A-Za-z_]\w*(?=:)/y],
    ['f', /[A-Za-z_]\w*(?=\()/y],
    LITERAL,
    NUMBER,
    PUNCTUATION,
  ],
  python: [
    HASH_COMMENT,
    ['s', /f?"(?:[^"\\\n]|\\.)*"/y, [['v', /\{[^}]+\}/y]]],
    ['s', SINGLE_QUOTED],
    ['k', /[A-Za-z_]\w*(?==)/y],
    ['f', /[A-Za-z_]\w*(?=\()/y],
    NUMBER,
    PUNCTUATION,
  ],
  text: [TO_REPLACE],
  // What the hub says back: to be read, so it has no copy button (code-blocks.ts).
  output: [TO_REPLACE],
};

const tokensOf = (text: string, rules: readonly Rule[], outer?: Kind): Token[] => {
  const tokens: Token[] = [];
  let plain = '';
  const flush = (): void => {
    if (plain !== '') tokens.push([outer, plain]);
    plain = '';
  };
  let at = 0;
  while (at < text.length) {
    let taken = 0;
    for (const [kind, pattern, parts] of rules) {
      pattern.lastIndex = at;
      const found = pattern.exec(text)?.[0] ?? '';
      if (found === '') continue;
      flush();
      tokens.push(...(parts === undefined ? [[kind, found] as const] : tokensOf(found, parts, kind)));
      taken = found.length;
      break;
    }
    if (taken === 0) {
      plain += text.charAt(at);
      taken = 1;
    }
    at += taken;
  }
  flush();
  return tokens;
};

/** The spaces a line starts with, as far as docs.css has a hanging indent for them. */
const leadOf = (line: string): number => {
  const spaces = /^ */.exec(line)?.[0].length ?? 0;
  return Math.min(spaces - (spaces % 2), 12);
};

/**
 * Code as markup: each line in a block of its own, its newline inside it, and
 * a span around each part that has a colour. A line that is too long wraps with
 * a hanging indent (docs.css), which starts from the line's own leading spaces
 * in data-lead, so a wrapped line in a rule file never looks like the next level.
 */
export const highlight = (code: string, language: Language): string => {
  const lines: { text: string; markup: string }[] = [{ text: '', markup: '' }];
  for (const [kind, text] of tokensOf(code, RULES[language])) {
    for (const piece of text.split(/(?<=\n)/)) {
      const line = lines.at(-1);
      if (line === undefined || piece === '') continue;
      line.text += piece;
      line.markup += kind === undefined ? escapeHtml(piece) : `<span class="t-${kind}">${escapeHtml(piece)}</span>`;
      if (piece.endsWith('\n')) lines.push({ text: '', markup: '' });
    }
  }
  return lines
    .filter(({ text }) => text !== '')
    .map(({ text, markup }) => {
      const lead = leadOf(text);
      return `<span class="line"${lead === 0 ? '' : ` data-lead="${String(lead)}"`}>${markup}</span>`;
    })
    .join('');
};
