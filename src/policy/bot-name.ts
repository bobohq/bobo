// A bot's display name: what the owner calls it. The id stays the identity.
// A name is only for people to read, and evaluate() never looks at one.
//
// A bot can suggest a rule file, so a name is untrusted text until the owner
// accepts it. It must show as what it is: no character that cannot be seen
// or that turns text around, none that would let it pass for the hub's own
// words around it, and no name that reads like another bot's name or id.

import type { BotId } from './schema';

/** The most characters a name may have, counted as Unicode code points. */
export const MAX_BOT_NAME = 40;

/**
 * What is wrong with a name.
 * - `empty`: nothing, or only spaces.
 * - `too_long`: over `MAX_BOT_NAME` characters.
 * - `hidden`: a control character, a line break, a character that cannot be
 *   seen, or one that changes the direction of text.
 * - `spaces`: a space at an end, or two together, which a page would not show.
 * - `marks`: a round bracket, or a double quote that is not inside a word. The
 *   hub puts these around a name, so in a name they could fake its end.
 * - `taken`: it reads like another bot's name or id.
 */
export type BotNameProblem = 'empty' | 'too_long' | 'hidden' | 'spaces' | 'marks' | 'taken';

/**
 * One emoji, with the joiners and the style mark that belong inside it. They
 * are invisible characters everywhere else, and refused there.
 */
const EMOJI =
  /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*/gu;

/**
 * Control, format, private-use and unassigned characters, every space but the
 * ordinary one, characters that show as nothing, and the blank Braille cell.
 */
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u;

/** A mark with nothing to sit on, or more of them together than any script stacks. */
const LOOSE_MARKS = /^\p{M}|\p{M}{4}/u;

const DOUBLE_QUOTE = /["\u00AB\u00BB\u201C-\u201F\u2033\u2036\u05F4\u301D-\u301F\uFF02]/u;
/** A double quote inside a word, as Hebrew writes an acronym. It cannot pass for the end of a quote. */
const INSIDE_WORD = /(?<=\p{L})["\u201C-\u201F\u05F4](?=\p{L})/gu;
const ROUND_BRACKET = /[()\uFF08\uFF09\u207D\u207E\u208D\u208E\uFE59\uFE5A\uFE35\uFE36]/u;

/**
 * What two names are compared by: letter case, spaces, dashes and underscores
 * do not count, nor do full-width and other forms of the same letter. So
 * "Money Bot" reads like the id `money-bot`. Letters of another alphabet that
 * look alike are not caught, which is why the id always stands beside a name.
 */
export const foldName = (name: string): string =>
  name
    .normalize('NFKC')
    .replace(/[\s\p{Pd}\p{Pc}\p{Default_Ignorable_Code_Point}]/gu, '')
    .toUpperCase()
    .toLowerCase()
    .normalize('NFKC');

/** Which bots read like what: every folded id and name, with the bots it belongs to. */
export type Taken = ReadonlyMap<string, ReadonlySet<BotId>>;

/** Gathers the ids and names of a rule file's bots, so that each name is compared with all of them at once. */
export const takenBy = (ids: Iterable<BotId>, names: ReadonlyMap<BotId, string>): Taken => {
  const taken = new Map<string, Set<BotId>>();
  const add = (text: string, id: BotId): void => {
    const folded = foldName(text);
    const has = taken.get(folded);
    if (has === undefined) taken.set(folded, new Set([id]));
    else has.add(id);
  };
  for (const id of ids) add(id, id);
  for (const [id, name] of names) add(name, id);
  return taken;
};

/**
 * Checks a name for the bot `id`. Returns the first problem, or `undefined`
 * for a name that is fine. A bot's name may read like its own id.
 */
export const botNameProblem = (id: BotId, name: string, taken: Taken): BotNameProblem | undefined => {
  if (/^\s*$/u.test(name)) return 'empty';
  if (Array.from(name).length > MAX_BOT_NAME) return 'too_long';
  const plain = name.replace(EMOJI, 'x');
  if (HIDDEN.test(plain) || LOOSE_MARKS.test(plain)) return 'hidden';
  if (/^ | $| {2}/.test(name)) return 'spaces';
  if (ROUND_BRACKET.test(name) || DOUBLE_QUOTE.test(name.replace(INSIDE_WORD, ''))) return 'marks';
  for (const other of taken.get(foldName(name)) ?? []) if (other !== id) return 'taken';
  return undefined;
};
