// Reads the text of a rule file: YAML in, the parsed rules or one problem out.
//
// The rule file decides what every bot may do, so it is read as untrusted
// input and only a small part of YAML is taken. Refused outright: a second
// document, directives, tags, anchors, aliases, merge keys, keys that are not
// text, empty values, duplicate keys, deep nesting and a file over the size
// limit. What comes out holds only mappings, lists, text, true or false, and
// numbers.
//
// YAML 1.2 core rules apply, whatever the file says about itself: `yes`, `no`,
// `on` and `off` are text, never true or false. A `%YAML 1.1` line would
// change that, which is one reason directives are refused.
//
// The function takes text, not a path, so it runs on Cloudflare Workers and
// on Node. It never throws.

import {
  Composer,
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  LineCounter,
  Parser,
  type CST,
} from 'yaml';

import { checkRuleFile, type RuleFile } from '../policy';
import { NAME_PROBLEM } from './names';

/** The largest rule file that is read, in UTF-8 bytes. */
export const MAX_RULE_FILE_BYTES = 64 * 1024;

/** How deep mappings and lists may nest. A rule file needs four levels. */
const MAX_DEPTH = 10;

/** One problem in a rule file: the first one found. */
export interface RuleFileProblem {
  /**
   * `too_large`: over the size limit. `syntax`: not well-formed YAML.
   * `unsupported`: a part of YAML that a rule file may not use.
   * `schema`: well-formed, but not a valid rule file.
   */
  kind: 'too_large' | 'syntax' | 'unsupported' | 'schema';
  /** What is wrong and where, in plain words, ready to show the owner. */
  message: string;
  /** Where it is in the text, counting from 1. Absent when there is no one place. */
  line?: number;
  column?: number;
  /** For a `schema` problem: the field, as `checkRuleFile` names it, such as `rules.2.to`. */
  path?: string;
}

export type RuleFileResult =
  | { ok: true; rules: RuleFile }
  | { ok: false; problem: RuleFileProblem };

/** A problem found while reading, before it is given a line and a column. */
class Refused extends Error {
  readonly kind: RuleFileProblem['kind'];
  readonly offset: number | undefined;

  constructor(kind: RuleFileProblem['kind'], what: string, offset?: number) {
    super(what);
    this.kind = kind;
    this.offset = offset;
  }
}

const unsupported = (what: string, offset: number | undefined): never => {
  throw new Refused('unsupported', what, offset);
};

/** How many levels of mappings and lists a document holds, counted without recursion. */
const depthOf = (document: CST.Document): number => {
  let deepest = 0;
  const waiting: { token: CST.Token; depth: number }[] = [];
  if (document.value !== undefined) waiting.push({ token: document.value, depth: 1 });
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const { token, depth } = next;
    if (!('items' in token)) continue;
    deepest = Math.max(deepest, depth);
    // No need to look further down once the limit is passed.
    if (depth > MAX_DEPTH) break;
    for (const item of token.items) {
      if (item.key != null) waiting.push({ token: item.key, depth: depth + 1 });
      if (item.value !== undefined) waiting.push({ token: item.value, depth: depth + 1 });
    }
  }
  return deepest;
};

const shown = (text: string): string => (text.length > 40 ? `${text.slice(0, 40)}…` : text);

/** Says what a key or value was read as, for a message. */
const readAs = (value: unknown): string => {
  if (value === null) return 'nothing (null)';
  if (typeof value === 'string') return 'text';
  if (typeof value === 'number') return 'a number';
  if (typeof value === 'boolean') return 'true or false';
  return 'something else';
};

/** Where a node begins in the text. */
const start = (node: unknown): number | undefined => (isNode(node) ? node.range?.[0] : undefined);

/** Refuses a tag, an anchor or an alias on any node, key or value. */
const plainNode = (node: unknown): void => {
  if (!isNode(node)) return unsupported('This part of the file cannot be read.', undefined);
  if (isAlias(node) || node.anchor !== undefined) {
    return unsupported(
      'Anchors (&name) and aliases (*name) are not accepted. Write the value out where it is used.',
      start(node),
    );
  }
  if (node.tag !== undefined) {
    return unsupported(
      'Tags (such as !!str) are not accepted. Remove the tag, and put text in quotes.',
      start(node),
    );
  }
};

const keyOf = (key: unknown): string => {
  plainNode(key);
  if (!isScalar(key)) {
    return unsupported('A key must be text. This one is a list or a mapping.', start(key));
  }
  const name: unknown = key.value;
  if (typeof name !== 'string') {
    const source = shown(key.source ?? '');
    return unsupported(
      source === ''
        ? 'A key is missing here. Every value needs a name in front of it.'
        : `A key must be text. "${source}" is read as ${readAs(name)}. In quotes it would be text.`,
      start(key),
    );
  }
  if (name === '<<' && key.type === 'PLAIN') {
    return unsupported('Merge keys (<<) are not accepted. Write the fields out.', start(key));
  }
  return name;
};

/**
 * Turns a checked node into a plain value. Mappings become objects without a
 * prototype, so a key such as `__proto__` or `constructor` is a key like any
 * other and finds nothing inherited.
 */
const plainValue = (node: unknown): unknown => {
  plainNode(node);
  if (isMap(node)) {
    const mapping = Object.create(null) as Record<string, unknown>;
    for (const pair of node.items) {
      const key = keyOf(pair.key);
      const at = start(pair.key);
      const value = pair.value;
      if (Object.hasOwn(mapping, key)) {
        throw new Refused(
          'syntax',
          `The key "${shown(key)}" is written twice. A key may appear once.`,
          at,
        );
      }
      const empty =
        isScalar(value) &&
        value.value === null &&
        value.anchor === undefined &&
        value.tag === undefined;
      if (value === null || empty) {
        return unsupported(`"${shown(key)}" has no value. Give it one, or remove it.`, at);
      }
      mapping[key] = plainValue(value);
    }
    return mapping;
  }
  if (isSeq(node)) return node.items.map((item) => plainValue(item));
  if (isScalar(node)) {
    const value: unknown = node.value;
    if (typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value === null) {
      return unsupported(
        'An empty value (null) is not accepted. Give it a value, or remove it.',
        start(node),
      );
    }
    if (typeof value === 'number') {
      return unsupported('Infinity and not-a-number are not accepted as numbers.', start(node));
    }
  }
  return unsupported('This value cannot be read.', start(node));
};

/** The words that older YAML read as true or false. Here they are text. */
const OLD_BOOLEANS = /^(?:y|n|yes|no|on|off)$/i;

/**
 * Finds where a field path from `checkRuleFile` is in the text, and adds a
 * hint when the value there is one of YAML's surprises. A path that does not
 * lead all the way, as for a missing field, gives the nearest place above it.
 */
const locate = (root: unknown, path: string): { offset: number | undefined; hint: string } => {
  let node: unknown = root;
  let offset = start(root);
  let rest = path;
  while (rest !== '') {
    let next: unknown;
    let taken = '';
    if (isMap(node)) {
      // A key may itself hold a dot, so the longest key that fits is taken.
      for (const pair of node.items) {
        if (!isScalar(pair.key) || typeof pair.key.value !== 'string') continue;
        const key = pair.key.value;
        if ((rest === key || rest.startsWith(`${key}.`)) && key.length >= taken.length) {
          taken = key;
          next = pair.value;
          offset = start(pair.key) ?? offset;
        }
      }
    } else if (isSeq(node)) {
      taken = /^\d+/.exec(rest)?.[0] ?? '';
      next = taken === '' ? undefined : node.items[Number(taken)];
      offset = start(next) ?? offset;
    }
    if (next === undefined) return { offset, hint: '' };
    node = next;
    rest = rest.slice(taken.length + 1);
  }
  if (!isScalar(node)) return { offset, hint: '' };
  const value: unknown = node.value;
  const source = shown(node.source ?? '');
  if (typeof value === 'boolean' || typeof value === 'number') {
    return {
      offset,
      hint: ` It is written ${source}, read as ${readAs(value)}. In quotes it would be text.`,
    };
  }
  if (typeof value === 'string' && node.type === 'PLAIN' && OLD_BOOLEANS.test(value)) {
    const meant = /^(?:y|yes|on)$/i.test(value) ? 'true' : 'false';
    return {
      offset,
      hint: ` It is written ${source}, which is read as the text "${source}", not as ${meant}.`,
    };
  }
  return { offset, hint: '' };
};

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/**
 * Reads the text of a rule file. Returns the rules, checked by the policy's
 * `checkRuleFile`, or the first problem found. JSON is read the same way,
 * because JSON is YAML.
 */
export function parseRuleFile(text: string): RuleFileResult {
  const lines = new LineCounter();
  const problem = (
    kind: RuleFileProblem['kind'],
    what: string,
    offset?: number,
    path?: string,
  ): RuleFileResult => {
    const found: RuleFileProblem = { kind, message: sentence(what) };
    if (offset !== undefined) {
      const { line, col } = lines.linePos(offset);
      // The line counter says 0 when it has seen no line at all.
      found.line = Math.max(line, 1);
      found.column = Math.max(col, 1);
      const where = `Line ${String(found.line)}, column ${String(found.column)}`;
      found.message = `${where}: ${found.message}`;
    }
    if (path !== undefined) found.path = path;
    return { ok: false, problem: found };
  };

  try {
    // One character is at least one byte, so the short test spares the long one.
    if (
      text.length > MAX_RULE_FILE_BYTES ||
      new TextEncoder().encode(text).length > MAX_RULE_FILE_BYTES
    ) {
      const limit = `${String(MAX_RULE_FILE_BYTES / 1024)} KiB`;
      return problem('too_large', `The rule file is larger than ${limit}, the most that is read`);
    }

    // First pass, on the tokens, before anything is built from them: one
    // document, no directives, and no nesting deep enough to exhaust the stack
    // of the code that builds the tree.
    const tokens: CST.Token[] = [];
    let documents = 0;
    for (const token of new Parser(lines.addNewLine).parse(text)) {
      if (token.type === 'directive') {
        return problem(
          'unsupported',
          'Directives (lines that start with %) are not accepted. Remove the line',
          token.offset,
        );
      }
      if (token.type === 'document') {
        documents += 1;
        if (documents > 1) {
          return problem(
            'unsupported',
            'The file holds more than one document. Keep only one',
            token.offset,
          );
        }
        if (depthOf(token) > MAX_DEPTH) {
          return problem(
            'unsupported',
            `Mappings and lists are nested more than ${String(MAX_DEPTH)} deep. Four is enough`,
            token.offset,
          );
        }
      }
      tokens.push(token);
    }

    const composer = new Composer({
      version: '1.2',
      schema: 'core',
      merge: false,
      strict: true,
      uniqueKeys: true,
      prettyErrors: false,
      logLevel: 'silent',
    });
    const [document] = [...composer.compose(tokens)];
    const contents = document?.contents ?? null;
    const empty = contents === null || (isScalar(contents) && contents.value === null);
    if (document === undefined || contents === null || empty) {
      return problem('syntax', 'The rule file is empty. It needs at least bots and rules');
    }

    const broken = document.errors[0];
    if (broken !== undefined) {
      const what =
        broken.code === 'DUPLICATE_KEY'
          ? 'This key is written twice in the same mapping. A key may appear once'
          : broken.code === 'TAB_AS_INDENT'
            ? 'A tab is used to indent. Indent with spaces'
            : broken.message;
      return problem('syntax', what, broken.pos[0]);
    }

    const rules = plainValue(contents);

    // Whatever the library still warns about is not something to guess at.
    const warning = document.warnings[0];
    if (warning !== undefined) return problem('syntax', warning.message, warning.pos[0]);

    const check = checkRuleFile(rules);
    if (!check.ok) {
      if (check.path === '') {
        return problem(
          'schema',
          'The rule file must be a mapping with bots and rules at the top',
          start(contents),
          '',
        );
      }
      const { offset, hint } = locate(contents, check.path);
      if (check.name_problem !== undefined) {
        const what = `"${shown(check.path)}" is not a name a bot can have. ${NAME_PROBLEM[check.name_problem]}`;
        return problem('schema', what, offset, check.path);
      }
      return problem(
        'schema',
        `"${shown(check.path)}" is missing or not valid.${hint} See docs/policy/rule-file.md`,
        offset,
        check.path,
      );
    }
    return { ok: true, rules: rules as RuleFile };
  } catch (error) {
    if (error instanceof Refused) return problem(error.kind, error.message, error.offset);
    // Anything unexpected is a refusal too: nothing is loaded.
    return problem('syntax', 'The rule file could not be read');
  }
}
