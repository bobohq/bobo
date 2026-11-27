// A plain view of a text for the detectors to scan. Characters that look like
// nothing, or like an ordinary space, dash or digit, are easy ways to slip a
// number past a pattern. The view drops or replaces them and remembers where
// each of its characters came from, so a hit can be cut out of the original.

/** `text` is what the detectors scan. `at[i]` is where its character `i` sits in the original. */
export interface View {
  text: string;
  at: number[];
}

const between = (code: number, low: number, high: number): boolean => code >= low && code <= high;

/** Invisible characters: soft hyphen, zero-width marks, direction marks, byte-order mark. */
const isInvisible = (code: number): boolean =>
  code === 0x00ad ||
  between(code, 0x200b, 0x200f) ||
  between(code, 0x202a, 0x202e) ||
  between(code, 0x2060, 0x2064) ||
  code === 0xfeff;

/** Spaces other than the ordinary one, including tab. Line breaks stay as they are. */
const isOddSpace = (code: number): boolean =>
  code === 0x0009 ||
  code === 0x00a0 ||
  code === 0x1680 ||
  between(code, 0x2000, 0x200a) ||
  code === 0x202f ||
  code === 0x205f ||
  code === 0x3000;

/** Dashes other than the ordinary hyphen. */
const isOddDash = (code: number): boolean =>
  between(code, 0x2010, 0x2015) ||
  code === 0x2212 ||
  code === 0xfe58 ||
  code === 0xfe63 ||
  code === 0xff0d;

/** The ASCII digit a full-width or Arabic-Indic digit stands for, or -1. */
const digitValue = (code: number): number => {
  if (between(code, 0xff10, 0xff19)) return code - 0xff10;
  if (between(code, 0x0660, 0x0669)) return code - 0x0660;
  if (between(code, 0x06f0, 0x06f9)) return code - 0x06f0;
  return -1;
};

const SPACE = 0x20;
const HYPHEN = 0x2d;
const ZERO = 0x30;

export const viewOf = (original: string): View => {
  const codes: number[] = [];
  const at: number[] = [];
  for (let index = 0; index < original.length; index += 1) {
    const code = original.charCodeAt(index);
    if (isInvisible(code)) continue;
    const digit = digitValue(code);
    if (digit >= 0) codes.push(ZERO + digit);
    else if (isOddSpace(code)) codes.push(SPACE);
    else if (isOddDash(code)) codes.push(HYPHEN);
    else codes.push(code);
    at.push(index);
  }

  // Joined in pieces: one call with every code would overflow the argument list on a long text.
  const pieces: string[] = [];
  for (let start = 0; start < codes.length; start += 8192) {
    pieces.push(String.fromCharCode(...codes.slice(start, start + 8192)));
  }
  return { text: pieces.join(''), at };
};

/** Turns a range of the view into the range of the original that it covers. */
export const originalRange = (view: View, start: number, end: number): [number, number] => {
  const first = view.at[start];
  const last = view.at[end - 1];
  if (first === undefined || last === undefined) return [0, 0];
  return [first, last + 1];
};
