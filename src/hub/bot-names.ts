// Changing what a bot is called, from the owner's setup page.
//
// The name lives in the rule file and nowhere else, so changing it means
// changing that file. The file is the owner's text, with comments and columns
// of its own, so it is not written anew from what was read. The YAML library
// says where the bot's entry is, and only the characters of the name are
// put in, replaced or taken out. Then the new text is read again, by the same
// loader as any rule file, and used only if it says exactly what the old one
// said apart from that one name. Where that cannot be done, nothing changes
// and the owner is told to edit the file.

import { isMap, isScalar, parseDocument, type Pair, type Scalar, type YAMLMap } from 'yaml';

import { botNameProblem, namesOf, takenBy, type BotId, type RuleFile } from '../policy';
import { NAME_PROBLEM } from './names';
import { escapeHtml } from './page';
import { parseRuleFile } from './rules';

export type Renamed =
  | { ok: true; text: string; rules: RuleFile }
  | { ok: false; reason: 'same' }
  | { ok: false; reason: 'refused'; message: string };

const BY_HAND = 'This name cannot be changed here without touching the rest of your rule file. Change it in the file below.';

/** A piece of the text to take out, and what to put there. */
interface Splice {
  from: number;
  to: number;
  put: string;
}

const splice = (text: string, { from, to, put }: Splice): string => text.slice(0, from) + put + text.slice(to);

const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1;

/** Where the line that holds `at` ends, before its line break. */
const lineEnd = (text: string, at: number): number => {
  const next = text.indexOf('\n', at);
  if (next === -1) return text.length;
  return text[next - 1] === '\r' && next > at ? next - 1 : next;
};

/** Where a key begins and where its value ends, comments not included. */
const spanOf = (pair: Pair): { from: number; to: number } | undefined => {
  if (!isScalar(pair.key) || !isScalar(pair.value)) return undefined;
  const from = pair.key.range?.[0];
  const to = pair.value.range?.[1];
  return from === undefined || to === undefined ? undefined : { from, to };
};

/** Puts a name in after the last thing the entry says, so that columns the owner lined up stay lined up. */
function add(text: string, entry: YAMLMap, name: string): Splice | undefined {
  const first = entry.items[0];
  const last = entry.items.at(-1);
  const start = first === undefined ? undefined : spanOf(first)?.from;
  const end = last === undefined ? undefined : spanOf(last)?.to;
  if (start === undefined || end === undefined) return undefined;
  const key = text[start] === '"' ? '"name"' : 'name';
  if (entry.flow === true) return { from: end, to: end, put: `, ${key}: ${name}` };
  // A line of its own, below the last one and any comment at the end of it.
  const indent = text.slice(lineStart(text, start), start);
  if (!/^ +$/.test(indent)) return undefined;
  const at = lineEnd(text, end);
  return { from: at, to: at, put: `${text.includes('\r\n') ? '\r\n' : '\n'}${indent}${key}: ${name}` };
}

/** Takes a name out, with the comma or the line that was only its own. A comment beside it stays. */
function remove(text: string, entry: YAMLMap, index: number): Splice | undefined {
  const pair = entry.items[index];
  const span = pair === undefined ? undefined : spanOf(pair);
  if (pair === undefined || span === undefined) return undefined;
  let { from, to } = span;
  // A comment between the field and its value would go with them.
  const [keyEnd, valueStart] = [(pair.key as Scalar).range?.[1], (pair.value as Scalar).range?.[0]];
  if (!/^\s*:\s*$/.test(text.slice(keyEnd, valueStart))) return undefined;
  const spaces = /^[ \t]*/.exec(text.slice(to))?.[0].length ?? 0;
  if (entry.flow === true) {
    const comma = /^[ \t]*,[ \t]*/.exec(text.slice(to));
    const previous = entry.items[index - 1];
    const end = previous === undefined ? undefined : spanOf(previous)?.to;
    if (comma !== null) to += comma[0].length;
    // The last one: the comma before it goes, unless a comment stands between. A comma too many is no problem.
    else if (end !== undefined && /^\s*,\s*$/.test(text.slice(end, from))) from = end;
  } else if (text[to + spaces] === '#') {
    to += spaces;
  }
  // A line that would be left blank goes too.
  const start = lineStart(text, from);
  const next = text.indexOf('\n', to);
  if (next !== -1 && text.slice(start, from).trim() === '' && text.slice(to, next).trim() === '') {
    return { from: start, to: next + 1, put: '' };
  }
  return { from, to, put: '' };
}

/** The same value, whatever the order of its keys. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, each: unknown) =>
    typeof each === 'object' && each !== null && !Array.isArray(each)
      ? Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : 1)))
      : each,
  );

/** The rules as they should read once `id` is called `name`. */
const expected = (rules: RuleFile, id: BotId, name: string | undefined): RuleFile => {
  const entry = { ...rules.bots[id] } as RuleFile['bots'][string];
  delete entry.name;
  return { ...rules, bots: { ...rules.bots, [id]: name === undefined ? entry : { ...entry, name } } };
};

/** What the owner typed, as a name: spaces at the ends dropped, several in a row made one. Empty: no name. */
export const typedName = (given: string): string | undefined => {
  const name = given.replace(/[ \u00a0]+/g, ' ').trim();
  return name === '' ? undefined : name;
};

/**
 * The rule file `text` with only the name of the bot `id` changed.
 * `undefined` removes it. The rest of the text stays as it is, comments and
 * layout too. Changes nothing itself.
 */
export function renameBot(text: string, id: BotId, name: string | undefined): Renamed {
  const refused = (message: string): Renamed => ({ ok: false, reason: 'refused', message });
  // Everything below reads a file that this accepted: no aliases, tags or second document.
  const before = parseRuleFile(text);
  if (!before.ok || !Object.hasOwn(before.rules.bots, id)) return refused(BY_HAND);
  const names = namesOf(before.rules);
  if (names.get(id) === name) return { ok: false, reason: 'same' };
  if (name !== undefined) {
    const problem = botNameProblem(id, name, takenBy(Object.keys(before.rules.bots), names));
    if (problem !== undefined) return refused(NAME_PROBLEM[problem]);
  }

  const bots = parseDocument(text, { version: '1.2', schema: 'core', logLevel: 'silent' }).get('bots', true);
  const entry = isMap(bots) ? bots.get(id, true) : undefined;
  if (!isMap(entry)) return refused(BY_HAND);
  const index = entry.items.findIndex(({ key }) => isScalar(key) && key.value === 'name');
  // JSON's quoting is YAML's too, and leaves nothing for YAML to read another way.
  const written = JSON.stringify(name ?? '');
  let change: Splice | undefined;
  if (name === undefined) change = remove(text, entry, index);
  else if (index === -1) change = add(text, entry, written);
  else {
    const value = entry.items[index]?.value;
    if (isScalar(value) && value.range != null && value.type !== 'BLOCK_FOLDED' && value.type !== 'BLOCK_LITERAL') {
      change = { from: value.range[0], to: value.range[1], put: written };
    }
  }
  if (change === undefined) return refused(BY_HAND);

  const changed = splice(text, change);
  const after = parseRuleFile(changed);
  if (!after.ok) return refused(after.problem.kind === 'too_large' ? after.problem.message : BY_HAND);
  if (canonical(after.rules) !== canonical(expected(before.rules, id, name))) return refused(BY_HAND);
  return { ok: true, text: changed, rules: after.rules };
}

/**
 * The small form that changes one bot's name. It carries the fingerprint of the
 * file the owner saw. `typed` is what the owner typed, when that was refused.
 */
export const nameForm = (
  action: string,
  bot: { id: string; name?: string; typed?: string },
  fingerprint: string,
): string => `<form method="post" action="${action}">
<input type="hidden" name="bot" value="${escapeHtml(bot.id)}">
<input type="hidden" name="rules" value="${escapeHtml(fingerprint)}">
<label for="name-${escapeHtml(bot.id)}">What you call it</label>
<p class="hint" id="name-hint-${escapeHtml(bot.id)}">Its id, ${escapeHtml(bot.id)}, stays the same, and so do its key and your rules. Leave this empty for no name.</p>
<input type="text" id="name-${escapeHtml(bot.id)}" name="name" value="${escapeHtml(bot.typed ?? bot.name ?? '')}" dir="auto" autocomplete="off" aria-label="Name of ${escapeHtml(bot.id)}" aria-describedby="name-hint-${escapeHtml(bot.id)}">
<button type="submit" aria-label="Change name of ${escapeHtml(bot.id)}">Change name</button>
</form>`;
