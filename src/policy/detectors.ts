// The detectors: card numbers, bank account numbers, API keys, one-time codes
// and ID numbers. They run on every message and reply. Each scan is a single
// pass with no pattern that can backtrack badly, so a long hostile text costs
// time in proportion to its length and no more.

import type { DetectorName } from './schema';
import { originalRange, viewOf } from './text';

/** One finding: which detector, and the range of the original text it covers. */
export interface Hit {
  detector: DetectorName;
  start: number;
  end: number;
}

/** A finding in the scanned view, before it is mapped back to the original. */
type Found = Hit;

const isDigits = (value: string): boolean => /^\d+$/.test(value);

// --- card_number ------------------------------------------------------------

/** Luhn checksum over a string of digits. */
const luhn = (digits: string): boolean => {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let value = digits.charCodeAt(index) - 48;
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
};

const DIGIT_RUN = /\d(?:[ -]{0,2}\d)+/g;
const DIGIT_GROUP = /\d+/g;

/**
 * 13 to 19 digits with a valid Luhn checksum. Digits may be grouped with one
 * or two spaces or hyphens. Inside a longer run of grouped digits, only whole
 * groups are tried, so a card number next to another number is still found.
 */
const findCards = (text: string): Found[] => {
  const found: Found[] = [];
  for (const run of text.matchAll(DIGIT_RUN)) {
    const groups = [...run[0].matchAll(DIGIT_GROUP)].map((group) => ({
      digits: group[0],
      start: run.index + group.index,
    }));
    let first = 0;
    while (first < groups.length) {
      let digits = '';
      let best = -1;
      for (let last = first; last < groups.length; last += 1) {
        digits += groups[last]?.digits ?? '';
        if (digits.length > 19) break;
        if (digits.length >= 13 && luhn(digits) && !/^0+$/.test(digits)) best = last;
      }
      const from = groups[first];
      const to = groups[best];
      if (from !== undefined && to !== undefined) {
        found.push({
          detector: 'card_number',
          start: from.start,
          end: to.start + to.digits.length,
        });
        first = best + 1;
      } else {
        first += 1;
      }
    }
  }
  return found;
};

// --- bank_account -----------------------------------------------------------

const isAlphanumeric = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

/** The IBAN check: move the first four characters to the end, read letters as 10 to 35, and take the remainder by 97. */
const ibanRemainder = (iban: string): number => {
  const rearranged = (iban.slice(4) + iban.slice(0, 4)).toUpperCase();
  let remainder = 0;
  for (let index = 0; index < rearranged.length; index += 1) {
    const code = rearranged.charCodeAt(index);
    remainder = code <= 57 ? (remainder * 10 + (code - 48)) % 97 : (remainder * 100 + (code - 55)) % 97;
  }
  return remainder;
};

const IBAN_START = /(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}/g;
const IBAN_MIN = 15;
const IBAN_MAX = 34;

/**
 * An IBAN: two letters, two check digits, then letters and digits, 15 to 34
 * characters in all, written together or in groups with single spaces, with a
 * valid check. Where words follow, each place a group ends is tried.
 */
const findIbans = (text: string): Found[] => {
  const found: Found[] = [];
  IBAN_START.lastIndex = 0;
  for (let match = IBAN_START.exec(text); match !== null; match = IBAN_START.exec(text)) {
    const start = match.index;
    let compact = '';
    let position = start;
    // Where a group ends, with the characters gathered up to there.
    const ends: { end: number; compact: string }[] = [];
    while (position < text.length && compact.length < IBAN_MAX) {
      const code = text.charCodeAt(position);
      if (isAlphanumeric(code)) {
        compact += text.charAt(position);
        position += 1;
        if (!isAlphanumeric(text.charCodeAt(position)) && compact.length >= IBAN_MIN) {
          ends.push({ end: position, compact });
        }
      } else if (code === 32 && isAlphanumeric(text.charCodeAt(position + 1))) {
        position += 1;
      } else {
        break;
      }
    }
    const valid = ends.reverse().find((candidate) => ibanRemainder(candidate.compact) === 1);
    if (valid !== undefined) {
      found.push({ detector: 'bank_account', start, end: valid.end });
      IBAN_START.lastIndex = valid.end;
    }
  }
  return found;
};

// --- api_key ----------------------------------------------------------------

// Each pattern can only start where a key could start, so a long run of
// key-like characters is scanned once, not once per character.
const KEY_PATTERNS: readonly RegExp[] = [
  // Amazon Web Services access key id
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  // GitHub tokens
  /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{36,255}/g,
  /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{22,255}/g,
  // GitLab personal access token
  /(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20,255}/g,
  // "sk-" keys, as several AI providers issue them
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,255}/g,
  // Stripe secret and restricted keys
  /(?<![A-Za-z0-9_])[sr]k_(?:live|test)_[A-Za-z0-9]{16,255}/g,
  // Slack tokens
  /(?<![A-Za-z0-9-])xox[abeprs]-[A-Za-z0-9-]{10,255}/g,
  // Google API key
  /(?<![A-Za-z0-9_-])AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
  // npm token
  /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g,
  // Telegram bot token
  /(?<![A-Za-z0-9_:-])\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
  // JSON Web Token
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  // A private key block, up to its end line or the end of the text
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
];

const findKeys = (text: string): Found[] =>
  KEY_PATTERNS.flatMap((pattern) =>
    [...text.matchAll(pattern)].map(
      (match): Found => ({
        detector: 'api_key',
        start: match.index,
        end: match.index + match[0].length,
      }),
    ),
  );

// --- one_time_code and id_number --------------------------------------------

interface Word {
  text: string;
  start: number;
  end: number;
}

const WORD = /[\p{L}\p{N}]+/gu;

const wordsOf = (text: string): Word[] =>
  [...text.matchAll(WORD)].map((match) => ({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }));

/** Words that say a nearby number is a one-time code. English and Hebrew. */
const CODE_WORDS = new Set([
  'code',
  'codes',
  'otp',
  'pin',
  'passcode',
  'verification',
  'verify',
  '2fa',
  'mfa',
  'קוד',
  'הקוד',
  'אימות',
]);

const WORDS_BEFORE = 5;
const WORDS_AFTER = 4;
const SENTENCE_END = /[.!?]/;

/** Whether a code word sits within `reach` words of `from`, in one direction, in the same sentence. */
const hasCodeWordNear = (
  text: string,
  words: readonly Word[],
  from: number,
  step: 1 | -1,
  reach: number,
): boolean => {
  let previous = words[from];
  for (let distance = 1; distance <= reach; distance += 1) {
    const word = words[from + step * distance];
    if (previous === undefined || word === undefined) return false;
    const gap = step === 1 ? text.slice(previous.end, word.start) : text.slice(word.end, previous.start);
    if (SENTENCE_END.test(gap)) return false;
    if (CODE_WORDS.has(word.text.toLowerCase())) return true;
    previous = word;
  }
  return false;
};

/**
 * 4 to 8 digits, or two groups of 3 joined by a space or hyphen, with a word
 * like "code", "OTP", "PIN" or "verification" a few words before or after.
 */
const findCodes = (text: string, words: readonly Word[]): Found[] => {
  const found: Found[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word === undefined || !isDigits(word.text)) continue;
    let last = index;
    const next = words[index + 1];
    if (
      word.text.length === 3 &&
      next?.text.length === 3 &&
      isDigits(next.text) &&
      /^[ -]$/.test(text.slice(word.end, next.start))
    ) {
      last = index + 1;
    } else if (word.text.length < 4 || word.text.length > 8) {
      continue;
    }
    if (
      hasCodeWordNear(text, words, index, -1, WORDS_BEFORE) ||
      hasCodeWordNear(text, words, last, 1, WORDS_AFTER)
    ) {
      found.push({ detector: 'one_time_code', start: word.start, end: words[last]?.end ?? word.end });
    }
    index = last;
  }
  return found;
};

/** The check digit of an Israeli ID number: weights 1 and 2 in turn, digits of each product added. */
const isIsraeliId = (digits: string): boolean => {
  if (digits.length !== 9 || /^0+$/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < 9; index += 1) {
    const product = (digits.charCodeAt(index) - 48) * ((index % 2) + 1);
    sum += product > 9 ? product - 9 : product;
  }
  return sum % 10 === 0;
};

const US_SSN = /(?<![\p{L}\p{N}-])(\d{3})-(\d{2})-(\d{4})(?![\p{L}\p{N}-])/gu;

/**
 * National ID numbers:
 * - Israel: 9 digits standing alone, with a valid check digit.
 * - United States Social Security number: written `123-45-6789`, leaving out
 *   the ranges that are never issued.
 */
const findIds = (text: string, words: readonly Word[]): Found[] => {
  const found: Found[] = [];
  for (const word of words) {
    if (isDigits(word.text) && isIsraeliId(word.text)) {
      found.push({ detector: 'id_number', start: word.start, end: word.end });
    }
  }
  for (const match of text.matchAll(US_SSN)) {
    const [whole, area, group, serial] = match;
    const neverIssued =
      area === '000' || area === '666' || area?.startsWith('9') === true || group === '00' || serial === '0000';
    if (!neverIssued) {
      found.push({ detector: 'id_number', start: match.index, end: match.index + whole.length });
    }
  }
  return found;
};

// --- together ---------------------------------------------------------------

/** Every finding in a text, as ranges of that text. Findings may overlap. */
export const detect = (text: string): Hit[] => {
  const view = viewOf(text);
  const words = wordsOf(view.text);
  const found = [
    ...findCards(view.text),
    ...findIbans(view.text),
    ...findKeys(view.text),
    ...findCodes(view.text, words),
    ...findIds(view.text, words),
  ];
  return found.map((one) => {
    const [start, end] = originalRange(view, one.start, one.end);
    return { detector: one.detector, start, end };
  });
};

/** A text with its findings cut out, and the detectors that were cut, in order of appearance. */
export interface Redacted {
  text: string;
  detectors: DetectorName[];
}

/**
 * Replaces each finding with the detector's name in brackets. Where findings
 * overlap, they become one, named after the one that starts first (the longer
 * one if they start together), and everything either covered is cut.
 */
export const redact = (text: string, hits: readonly Hit[]): Redacted => {
  const sorted = [...hits].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Hit[] = [];
  for (const hit of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && hit.start < last.end) {
      last.end = Math.max(last.end, hit.end);
    } else {
      merged.push({ ...hit });
    }
  }

  const detectors: DetectorName[] = [];
  let out = '';
  let position = 0;
  for (const hit of merged) {
    out += `${text.slice(position, hit.start)}[${hit.detector}]`;
    position = hit.end;
    if (!detectors.includes(hit.detector)) detectors.push(hit.detector);
  }
  return { text: out + text.slice(position), detectors };
};
