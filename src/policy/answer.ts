// Answer shapes: the only forms a reply may take when its rule names one.
// A shape limits what a reply can carry at all, which is stronger than
// scanning free text.

import type { AnswerShape } from './schema';

/** The most digits a `number` reply may have, so a number cannot carry a long secret. */
const NUMBER_MAX_DIGITS = 15;

/**
 * The words that say yes or no, and the plain form each is delivered in. Every
 * word becomes `yes` or `no`, so the reply still says one of two things and
 * nothing about the language it was written in.
 */
const YES_NO: ReadonlyMap<string, 'yes' | 'no'> = new Map([
  ['yes', 'yes'],
  ['no', 'no'],
  ['כן', 'yes'],
  ['לא', 'no'],
]);

const NUMBER = /^-?(\d+)(?:\.(\d+))?$/;
const TIME_WINDOW = /^(?:(\d{4})-(\d{2})-(\d{2}) )?(\d{2}):(\d{2})-(\d{2}):(\d{2})$/;

const isRealDate = (year: number, month: number, day: number): boolean => {
  if (month < 1 || month > 12 || day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0);
};

const fitNumber = (text: string): string | undefined => {
  const parts = NUMBER.exec(text);
  if (parts === null) return undefined;
  const digits = (parts[1]?.length ?? 0) + (parts[2]?.length ?? 0);
  return digits <= NUMBER_MAX_DIGITS ? text : undefined;
};

const fitTimeWindow = (text: string): string | undefined => {
  const parts = TIME_WINDOW.exec(text);
  if (parts === null) return undefined;
  const [, year, month, day, ...clock] = parts;
  if (year !== undefined && !isRealDate(Number(year), Number(month), Number(day))) return undefined;
  const [startHour, startMinute, endHour, endMinute] = clock.map(Number);
  if (
    startHour === undefined ||
    startMinute === undefined ||
    endHour === undefined ||
    endMinute === undefined ||
    startHour > 23 ||
    endHour > 23 ||
    startMinute > 59 ||
    endMinute > 59
  ) {
    return undefined;
  }
  return endHour * 60 + endMinute > startHour * 60 + startMinute ? text : undefined;
};

/**
 * Fits a reply to an answer shape. Space around the reply and letter case are
 * ignored. Returns the reply in its plain form (trimmed, and `yes` or `no` for
 * yes-no), which is what gets delivered, or `undefined` if it does not fit.
 */
export const fitAnswer = (shape: AnswerShape, reply: string): string | undefined => {
  const text = reply.trim();
  switch (shape) {
    case 'yes-no':
      return YES_NO.get(text.toLowerCase());
    case 'number':
      return fitNumber(text);
    case 'time-window':
      return fitTimeWindow(text);
  }
};
