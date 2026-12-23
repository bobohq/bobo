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
  empty: 'A name cannot be empty or only spaces. A bot without a name has no "name" field.',
  too_long: `A name may have ${String(MAX_BOT_NAME)} characters at most.`,
  hidden:
    'This name holds a character that cannot be seen, breaks the line or turns text around. Type the name instead of pasting it.',
  spaces: 'A name has no space at its start or end, and never two together.',
  marks:
    'A name cannot hold round brackets, or a double quote outside a word: they mark where a name begins and ends.',
  taken: 'This name reads like the name or the id of another bot. Letter case, spaces and dashes do not count.',
};
