// A bot's display name: what the owner calls it. The id stays the identity.
// A name is only for people to read, and evaluate() never looks at one.
//
// A bot can suggest a rule file, so a name is untrusted text until the owner
// accepts it. It must show as what it is: no character that cannot be seen
// or that turns text around, none that would let it pass for the hub's own
// words around it, nothing that an app would turn into a link, and no name
// that reads like another bot's name or id, or like the hub or the owner.

import type { BotId } from './schema';

/** The most characters a name may have, counted as Unicode code points. */
export const MAX_BOT_NAME = 40;

/**
 * What is wrong with a name.
 * - `empty`: nothing, or only spaces and punctuation.
 * - `too_long`: over `MAX_BOT_NAME` characters.
 * - `hidden`: a control character, a line break, a character that cannot be
 *   seen, or one that changes the direction of text.
 * - `spaces`: a space at an end, or two together, which a page would not show.
 * - `marks`: a bracket of any kind, or a quotation mark that is not inside a
 *   word. The hub puts round brackets and double quotes around a name, so in a
 *   name these, and what looks like them, could fake its end.
 * - `address`: a web address, an `@` or a `/command`. Telegram and other apps
 *   turn these into something to tap, beside the hub's own buttons.
 * - `reserved`: it reads as what the hub calls itself or the owner.
 * - `taken`: it reads like another bot's name or id.
 */
export type BotNameProblem =
  | 'empty'
  | 'too_long'
  | 'hidden'
  | 'spaces'
  | 'marks'
  | 'address'
  | 'reserved'
  | 'taken';

/**
 * One emoji, with the joiners and the style mark that belong inside it. They
 * are invisible characters elsewhere, and refused there.
 */
const EMOJI =
  /[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*/gu;

/**
 * The one joiner that spelling needs between two letters: in Persian and other
 * languages in Arabic letters, and in the scripts of India and Sri Lanka.
 * `foldName` ignores it, so two names cannot differ by it alone.
 */
const JOINED = '[\\p{scx=Arab}\\p{scx=Deva}\\p{scx=Beng}\\p{scx=Guru}\\p{scx=Gujr}\\p{scx=Orya}\\p{scx=Taml}\\p{scx=Telu}\\p{scx=Knda}\\p{scx=Mlym}\\p{scx=Sinh}]';
const JOINER = new RegExp(`(?<=${JOINED})[\\u200C\\u200D](?=${JOINED})`, 'gu');

/**
 * Control, format, private-use and unassigned characters, every space but the
 * ordinary one, characters that show as nothing, and the blank Braille cell.
 */
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u;

/** A mark with nothing to sit on, or more of them together than any script stacks. */
const LOOSE_MARKS = /^\p{M}|\p{M}{4}/u;

/** Every bracket, and the pieces that tall ones are built from. */
const BRACKET = /[\p{Ps}\p{Pe}\u239B-\u23AE]/u;
/**
 * Every quotation mark but the curly apostrophe (U+2019), the characters drawn
 * like a double one, and two single ones together, which look like one.
 */
const QUOTE =
  /(?!\u2019)[\p{Pi}\p{Pf}]|["\u02BA\u02DD\u02EE\u02F5\u02F6\u05F4\u201A\u201E\u2033\u2034\u2036\u2037\u2057\u275B-\u2760\u2E42\u3003\u301D-\u301F\u{1F676}-\u{1F678}]|['`\u00B4\u02B9\u02BB-\u02BD\u02C8\u0374\u055A\u05F3\u2019\u2032\u2035]{2}/u;
/**
 * A double quote inside a word, as Hebrew writes an acronym, also when typed
 * as two single ones. It cannot pass for the end of a quote.
 */
const INSIDE_WORD = /(?<=\p{L}\p{M}*)(?:["\u201C-\u201F\u05F4]|['\u2019\u05F3]{2})(?=\p{L})/gu;

/** `https://`, an `@`, a `/command`, or a dot with no space after it, as in `example.com`. */
const ADDRESS = /:\/\/|@|(?:^|\s)\/[\p{L}\p{N}]|[\p{L}\p{N}]\.\p{L}{2}/u;

/** Marks on letters that read as the same letter without them: accents, and Hebrew and Arabic points. */
const ON_A_LETTER =
  /(?<=[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Arabic}0-9])\p{M}+/gu;

/**
 * What two names are compared by: letter case, spaces, punctuation and accents
 * do not count, nor do full-width and other forms of the same letter, and
 * `i`, `l`, `1` and `|` are one, as are `o` and `0`. So "Money Bot" reads like
 * the id `money-bot`, and "caIendar" like `calendar`. Not everything that looks
 * alike is caught, such as letters of two alphabets, which is why the id always
 * stands beside a name.
 */
export const foldName = (name: string): string =>
  name
    .normalize('NFKD')
    .toUpperCase()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\s\p{P}\p{Sk}\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(ON_A_LETTER, '')
    .replace(/[i1|]/g, 'l')
    .replace(/0/g, 'o');

/**
 * What the hub calls itself and the owner. Only a whole name is compared: a
 * phrase such as "approved by you" is not caught.
 */
const RESERVED: ReadonlySet<string> = new Set(
  ['bobo', 'hub', 'the hub', 'your hub', 'bobo hub', 'you', 'owner', 'the owner', 'your owner']
    .concat(['בובו', 'אתה', 'את', 'בעלים', 'הבעלים'])
    .map(foldName),
);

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

/** Another bot than `id` whose id or name folds to `folded`, if any. */
const readBy = (taken: Taken, folded: string, id: BotId): BotId | undefined => {
  for (const other of taken.get(folded) ?? []) if (other !== id) return other;
  return undefined;
};

/** Another bot than `id` whose id or name `text` reads like, if any. */
export const readsLike = (text: string, id: BotId, taken: Taken): BotId | undefined =>
  readBy(taken, foldName(text), id);

/**
 * Checks a name for the bot `id`. Returns the first problem, or `undefined`
 * for a name that is fine. A bot's name may read like its own id.
 */
export const botNameProblem = (id: BotId, name: string, taken: Taken): BotNameProblem | undefined => {
  const folded = foldName(name);
  if (/^\s*$/u.test(name)) return 'empty';
  if (Array.from(name).length > MAX_BOT_NAME) return 'too_long';
  const plain = name.replace(EMOJI, 'x').replace(JOINER, '');
  if (HIDDEN.test(plain) || LOOSE_MARKS.test(plain)) return 'hidden';
  if (/^ | $| {2}/.test(name)) return 'spaces';
  // As written, and with letters such as U+249C, which holds two brackets, taken apart.
  for (const text of [name, name.normalize('NFKC')]) {
    if (BRACKET.test(text) || QUOTE.test(text.replace(INSIDE_WORD, ''))) return 'marks';
    if (ADDRESS.test(text)) return 'address';
  }
  if (folded === '') return 'empty';
  if (RESERVED.has(folded)) return 'reserved';
  if (readBy(taken, folded, id) !== undefined) return 'taken';
  return undefined;
};
