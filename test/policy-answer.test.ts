// Answer shapes: what fits, what does not, and the plain form that is delivered.

import { describe, expect, it } from 'vitest';

import { fitAnswer } from '../src/policy/answer';

describe('policy answer shapes: yes-no', () => {
  it.each([
    ['yes', 'yes'],
    ['No', 'no'],
    ['  YES\n', 'yes'],
    ['כן', 'yes'],
    [' לא ', 'no'],
  ])('%j fits and is delivered as %j', (reply, plain) => {
    expect(fitAnswer('yes-no', reply)).toBe(plain);
  });

  it.each([
    '',
    'maybe',
    'yes.',
    'yes no',
    'כן.',
    'כן, נשארו 4210',
    'כן לא',
    'כ\u05bcן',
    'כן\u200f',
    'Yes, the balance is 4,210',
    'y',
    'yes​',
    'ｙｅｓ',
  ])('%j does not fit', (reply) => {
    expect(fitAnswer('yes-no', reply)).toBeUndefined();
  });
});

describe('policy answer shapes: number', () => {
  it.each([
    ['4210', '4210'],
    ['-3.5', '-3.5'],
    [' 0 ', '0'],
    ['123456789012345', '123456789012345'],
  ])('%j fits and is delivered as %j', (reply, plain) => {
    expect(fitAnswer('number', reply)).toBe(plain);
  });

  it.each([
    '',
    '4,210',
    '4210 NIS',
    '1e5',
    '.5',
    '5.',
    '+5',
    '--5',
    '1.2.3',
    '4 210',
    '0x10',
    '４２１０',
    '1234567890123456',
    '4111111111111111',
  ])('%j does not fit', (reply) => {
    expect(fitAnswer('number', reply)).toBeUndefined();
  });
});

describe('policy answer shapes: time-window', () => {
  it.each([
    ['14:00-15:30', '14:00-15:30'],
    [' 2026-12-03 14:00-15:30 ', '2026-12-03 14:00-15:30'],
    ['00:00-23:59', '00:00-23:59'],
    ['2028-02-29 09:00-10:00', '2028-02-29 09:00-10:00'],
  ])('%j fits and is delivered as %j', (reply, plain) => {
    expect(fitAnswer('time-window', reply)).toBe(plain);
  });

  it.each([
    ['', 'empty'],
    ['after lunch', 'words'],
    ['14:00', 'one time only'],
    ['14:00-14:00', 'an end that is not after the start'],
    ['15:30-14:00', 'an end before the start'],
    ['24:00-25:00', 'an hour past 23'],
    ['14:60-15:00', 'a minute past 59'],
    ['2026-13-01 14:00-15:00', 'a month past 12'],
    ['2026-02-30 14:00-15:00', 'a day the month does not have'],
    ['2027-02-29 14:00-15:00', 'February 29 in a year without one'],
    ['2026-12-03  14:00-15:30', 'two spaces after the date'],
    ['2026-12-03T14:00-15:30', 'a T after the date'],
    ['14:00-15:30 call me', 'words after it'],
    ['9:00-10:00', 'an hour with one digit'],
  ])('%j does not fit (%s)', (reply) => {
    expect(fitAnswer('time-window', reply)).toBeUndefined();
  });
});
