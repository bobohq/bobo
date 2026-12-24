// The shape of a bot id and of a topic, as docs/policy/rule-file.md gives it:
// 1 to 32 lowercase letters, digits and `-`, starting with a letter.
//
// The hub checks names before it stores, logs or shows them, so a name can
// never carry free text. Whether a well-formed name is known, and what it may
// do, is for the store and the policy to say.

//
// A bot may also have a display name, which is free text the owner chose. The
// policy checks it (src/policy/bot-name.ts). Wherever the hub names a bot to
// the owner, the id stands first and the name after it, in brackets.

import {
  MAX_BOT_NAME,
  namesOf,
  withName,
  type BotId,
  type BotNameProblem,
  type Topic,
} from '../policy';

export const NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export function isBotId(value: unknown): value is BotId {
  return typeof value === 'string' && NAME_PATTERN.test(value);
}

export function isTopic(value: unknown): value is Topic {
  return typeof value === 'string' && NAME_PATTERN.test(value);
}

export const NAME_FORM = '1 to 32 lowercase letters, digits and "-", starting with a letter';
export const TOPIC_EXAMPLE = 'dinner-budget';

/**
 * How to write a name that was typed as people write: capitals, and one space
 * or "_" between words. Only a hint for the one who sent it. The hub never
 * turns one name into another itself: what a rule names is what counts.
 */
export function nameHint(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[A-Za-z0-9]+(?:[ _-][A-Za-z0-9]+)*$/.test(value)) return undefined;
  const written = value.toLowerCase().replaceAll(/[ _]/g, '-');
  return NAME_PATTERN.test(written) ? written : undefined;
}

/** What the owner calls each bot that has a name, by id. */
export type BotNames = ReadonlyMap<string, string>;

/** A bot as the owner sees it: `finance (Money bot)`, or only the id. Not escaped. */
export const called = (id: string, names?: BotNames): string => withName(id, names?.get(id));

/** The names in the rule file in use. None if it cannot be loaded or read. */
export async function namesInUse(loadRules: () => unknown): Promise<BotNames> {
  try {
    return namesOf(await loadRules());
  } catch {
    return new Map();
  }
}

/** What is wrong with a bot's name, for the owner. */
export const NAME_PROBLEM: Readonly<Record<BotNameProblem, string>> = {
  empty:
    'A name needs a letter, a number or an emoji: it cannot be empty or only spaces and punctuation. A bot without a name has no "name" field.',
  too_long: `A name may have ${String(MAX_BOT_NAME)} characters at most.`,
  hidden:
    'This name holds a character that cannot be seen, breaks the line or turns text around. Type the name instead of pasting it. The flags of England, Scotland and Wales hold such characters too.',
  spaces: 'A name has no space at its start or end, and never two together.',
  marks:
    'A name cannot hold brackets, or a quotation mark outside a word: your hub puts round brackets and quotes around a name to show where it ends.',
  address:
    'A name cannot hold a web address, an @ or a /command: apps such as Telegram turn them into links. A dot between two words needs a space after it.',
  reserved: 'This name is what the hub calls itself or you, so a bot with it could pass for either.',
  taken:
    'This name reads like the name or the id of another bot. Letter case, spaces, punctuation and accents do not count, and neither does 1 for l or 0 for o.',
};
