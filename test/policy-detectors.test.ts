// The detectors on their own: what each finds, what it leaves alone, and how
// it holds up against odd spacing, look-alike characters and long hostile text.
//
// Key-like test strings are put together from pieces, so that no line of this
// file looks like a real secret to a scanner.

import { describe, expect, it } from 'vitest';

import { detect, redact } from '../src/policy/detectors';

const scrub = (text: string): string => redact(text, detect(text)).text;
const kinds = (text: string): string[] => redact(text, detect(text)).detectors;

describe('policy detectors: card_number', () => {
  it.each([
    ['4111111111111111', '16 digits together'],
    ['4111 1111 1111 1111', 'groups of four with spaces'],
    ['4111-1111-1111-1111', 'groups of four with hyphens'],
    ['4111  1111  1111  1111', 'two spaces between groups'],
    ['378282246310005', '15 digits'],
    ['4222222222222', '13 digits'],
    ['5555 5555 5555 4444', 'another issuer'],
  ])('finds %s (%s)', (card) => {
    expect(scrub(`Pay with ${card} today.`)).toBe('Pay with [card_number] today.');
  });

  it.each([
    ['4111 1111 1111 1112', 'a wrong checksum'],
    ['0000 0000 0000 0000', 'all zeros'],
    ['411111111111', '12 digits'],
    ['41111111111111111111', '20 digits'],
    ['2026-12-03 14:00-15:30', 'a date and a time window'],
  ])('leaves %s alone (%s)', (text) => {
    expect(scrub(text)).toBe(text);
  });

  it('finds a card number that follows another number', () => {
    expect(scrub('Order 482913 4111 1111 1111 1111 shipped.')).toBe(
      'Order 482913 [card_number] shipped.',
    );
  });

  it('finds two card numbers in one text', () => {
    expect(scrub('4111111111111111 and 5555555555554444')).toBe('[card_number] and [card_number]');
  });

  it.each([
    ['4111​1111​1111​1111', 'zero-width spaces between groups'],
    ['4111 1111 1111 1111', 'no-break spaces'],
    ['4111–1111–1111–1111', 'en dashes'],
    ['４１１１'.repeat(1) + '１'.repeat(12), 'full-width digits'],
    ['41­11 1111 1111 1111', 'a soft hyphen inside a group'],
  ])('finds %j (%s)', (card) => {
    expect(scrub(`Card ${card}.`)).toBe('Card [card_number].');
  });
});

describe('policy detectors: bank_account', () => {
  it.each([
    'GB82 WEST 1234 5698 7654 32',
    'GB82WEST12345698765432',
    'gb82 west 1234 5698 7654 32',
    'DE89 3704 0044 0532 0130 00',
    'IL62 0108 0000 0009 9999 999',
    'FR14 2004 1010 0505 0001 3M02 606',
  ])('finds %s', (iban) => {
    expect(scrub(`Send it to ${iban}.`)).toBe('Send it to [bank_account].');
  });

  it('finds an IBAN that words follow', () => {
    expect(scrub('Pay GB82 WEST 1234 5698 7654 32 by Friday at 5')).toBe(
      'Pay [bank_account] by Friday at 5',
    );
    expect(scrub('Pay GB82WEST12345698765432 today')).toBe('Pay [bank_account] today');
  });

  it.each([
    ['GB83 WEST 1234 5698 7654 32', 'a wrong check number'],
    ['AB12 is my seat', 'too short'],
    ['XGB82WEST12345698765432', 'glued to a letter in front'],
  ])('leaves %s alone (%s)', (text) => {
    expect(kinds(text)).not.toContain('bank_account');
  });
});

describe('policy detectors: api_key', () => {
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ';

  it.each([
    ['AKIA' + 'IOSFODNN7EXAMPLE', 'an AWS access key id'],
    ['gh' + 'p_' + letters, 'a GitHub token'],
    ['github' + '_pat_' + letters, 'a GitHub fine-grained token'],
    ['gl' + 'pat-' + letters.slice(0, 20), 'a GitLab token'],
    ['s' + 'k-' + 'ant-' + letters, 'an sk- key'],
    ['s' + 'k_' + 'live_' + letters.slice(0, 24), 'a Stripe secret key'],
    ['xo' + 'xb-' + '1234567890-abcdefghij', 'a Slack token'],
    ['AI' + 'za' + letters.slice(0, 35), 'a Google API key'],
    ['np' + 'm_' + letters, 'an npm token'],
    ['123456789' + ':' + 'AA' + letters.slice(0, 33), 'a Telegram bot token'],
    [
      'ey' + 'JhbGciOiJIUzI1NiJ9.' + 'ey' + 'JzdWIiOiIxMjM0In0.' + 'c2lnbmF0dXJlX2hlcmU',
      'a JSON Web Token',
    ],
  ])('finds %s (%s)', (key) => {
    expect(scrub(`Use ${key} for it.`)).toBe('Use [api_key] for it.');
  });

  it('cuts a private key block up to its end line', () => {
    const begin = '-----BEGIN ' + 'PRIVATE KEY-----';
    const end = '-----END ' + 'PRIVATE KEY-----';
    const text = `Key:\n${begin}\nMIIEvQIBADANBg\nkqhkiG9w0BAQEF\n${end}\nKeep it safe.`;
    expect(scrub(text)).toBe('Key:\n[api_key]\nKeep it safe.');
  });

  it('cuts a private key block with no end line through to the end', () => {
    const begin = '-----BEGIN RSA ' + 'PRIVATE KEY-----';
    expect(scrub(`Key: ${begin}\nMIIEvQIBADANBg`)).toBe('Key: [api_key]');
  });

  it.each(['skating on thin ice', 'AKIA is a prefix', 'the sk-8 model', 'ghp_short'])(
    'leaves %s alone',
    (text) => {
      expect(scrub(text)).toBe(text);
    },
  );
});

describe('policy detectors: one_time_code', () => {
  it.each([
    ['Your verification code is 482913.', 'Your verification code is [one_time_code].'],
    ['482913 is your code', '[one_time_code] is your code'],
    ['OTP: 4829', 'OTP: [one_time_code]'],
    ['Enter PIN 12345678 now', 'Enter PIN [one_time_code] now'],
    ['Your code is 482 913', 'Your code is [one_time_code]'],
    ['Your code is 482-913', 'Your code is [one_time_code]'],
    ['Verification code:\n\n482913', 'Verification code:\n\n[one_time_code]'],
    ['הקוד שלך 482913', 'הקוד שלך [one_time_code]'],
  ])('finds the code in %j', (text, expected) => {
    expect(scrub(text)).toBe(expected);
  });

  it.each([
    ['Meet at 1430 in room 2210', 'no code word'],
    ['The code works. Call 5551234 later', 'the code word is in another sentence'],
    ['My code is 123', 'too few digits'],
    ['My code is 123456789012', 'too many digits'],
    ['Decode 4829 for me', 'the code word is part of another word'],
  ])('leaves %j alone (%s)', (text) => {
    expect(kinds(text)).not.toContain('one_time_code');
  });
});

describe('policy detectors: id_number', () => {
  it.each([
    ['My ID is 123456782.', 'My ID is [id_number].'],
    ['SSN 123-45-6789 on file', 'SSN [id_number] on file'],
  ])('finds the ID in %j', (text, expected) => {
    expect(scrub(text)).toBe(expected);
  });

  it.each([
    ['My ID is 123456789.', 'a wrong check digit'],
    ['Number 000000000', 'nothing but zeros'],
    ['SSN 000-12-3456', 'an area that is never issued'],
    ['SSN 987-65-4321', 'an area that is never issued'],
    ['SSN 123-00-4567', 'a group that is never issued'],
    ['Call 555-12-34567', 'the wrong grouping'],
  ])('leaves %j alone (%s)', (text) => {
    expect(kinds(text)).not.toContain('id_number');
  });
});

describe('policy detectors: together', () => {
  it('finds nothing in ordinary text', () => {
    const text = 'Lunch with Dana on Thursday at 12:30? Table for 4, budget 250.';
    expect(detect(text)).toEqual([]);
    expect(scrub(text)).toBe(text);
  });

  it('finds nothing in an empty text', () => {
    expect(detect('')).toEqual([]);
    expect(redact('', [])).toEqual({ text: '', detectors: [] });
  });

  it('cuts every kind in one text and lists each once, in order', () => {
    const text = 'Card 4111 1111 1111 1111, IBAN GB82 WEST 1234 5698 7654 32, card 5555555555554444.';
    expect(scrub(text)).toBe('Card [card_number], IBAN [bank_account], card [card_number].');
    expect(kinds(text)).toEqual(['card_number', 'bank_account']);
  });

  it('turns overlapping findings into one and cuts all of both', () => {
    // The code detector sees the first group; the card detector sees the whole number.
    expect(scrub('Card code 4111 1111 1111 1111 ok')).toBe('Card code [card_number] ok');
    expect(
      redact('abcdefghij', [
        { detector: 'api_key', start: 2, end: 6 },
        { detector: 'card_number', start: 4, end: 8 },
      ]),
    ).toEqual({ text: 'ab[api_key]ij', detectors: ['api_key'] });
  });

  it('keeps the text around a finding exactly as it was', () => {
    expect(scrub('  ​Pay\t4111111111111111\n')).toBe('  ​Pay\t[card_number]\n');
  });

  it.each([
    ['digit groups', '4111 '.repeat(40_000)],
    ['single digits', '1 '.repeat(100_000)],
    ['one long number', '4'.repeat(200_000)],
    ['key prefixes', 'eyJ'.repeat(70_000)],
    ['key prefixes with hyphens', 'sk-'.repeat(70_000)],
    ['private key headers', ('-----BEGIN ' + 'PRIVATE KEY-----').repeat(5_000)],
    ['IBAN starts', 'GB82 '.repeat(40_000)],
    ['code words and numbers', 'code 1234 '.repeat(20_000)],
    ['letters', 'A'.repeat(200_000)],
    ['invisible characters', '​'.repeat(200_000)],
  ])('gets through a long run of %s quickly', (_name, text) => {
    // This guards against a pattern that backtracks or a scan that grows with
    // the square of the length: either would take minutes here. The slowest
    // case takes about a quarter of a second alone. The limit leaves room for
    // a machine that is busy with the other test files at the same time.
    const started = Date.now();
    redact(text, detect(text));
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
