// Attack: become the hub's owner through the first-run page, /setup/start,
// which takes the setup token in a form so an owner with only a phone can
// start. A stranger guesses tokens, sends the form from another page, or
// waits until the owner has a passkey and tries again. Every wrong token
// gets the same sentence and no Location, tries are limited before the
// token is looked at, a form from anywhere but the hub's own page is
// refused, the token is never shown back or kept, and once a passkey
// exists the page adds no other. Without a setup token the page is not
// there at all.

import { describe, expect, it } from 'vitest';

import { ORIGIN, SETUP_TOKEN, startAttackHub, type AttackHub } from './harness';

const START = '/setup/start';

interface Send {
  /** `null`: no Origin header at all. */
  origin?: string | null;
  /** The form's fields, or a raw body with `type`. */
  body?: string | FormData;
  type?: string | null;
  /** The address the request comes from, as Cloudflare names it. */
  address?: string;
  headers?: Record<string, string>;
  path?: string;
}

/** A POST to the first-run page, as its own form sends it unless told otherwise. */
function send(hub: AttackHub, token: string | undefined, options: Send = {}): Promise<Response> {
  const headers: Record<string, string> = { 'cf-connecting-ip': options.address ?? '203.0.113.7', ...options.headers };
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) headers['origin'] = origin;
  let body: string | FormData | undefined = options.body;
  if (body === undefined) body = token === undefined ? '' : new URLSearchParams({ token }).toString();
  const type = options.type === undefined ? 'application/x-www-form-urlencoded' : options.type;
  if (type !== null && !(body instanceof FormData)) headers['content-type'] = type;
  return hub.open(options.path ?? START, { method: 'POST', headers, body, redirect: 'manual' });
}

/** A well-formed multipart form, which the hub could read. */
function multipart(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return form;
}

interface Seen {
  status: number;
  body: string;
  location: string | null;
}

/** Reads a response, and checks that the setup token is nowhere in it. */
async function seen(response: Response): Promise<Seen> {
  const body = await response.text();
  expect(body).not.toContain(SETUP_TOKEN);
  for (const [name, value] of response.headers) expect(value, name).not.toContain(SETUP_TOKEN);
  return { status: response.status, body, location: response.headers.get('location') };
}

/** Every record the hub keeps, but its rate counters. */
async function kept(hub: AttackHub): Promise<string> {
  const entries = await hub.store.kvList('', hub.clock.now, { limit: 1000 });
  return JSON.stringify([await hub.snapshot(), entries.filter((entry) => !entry.key.startsWith('rate:'))]);
}

const near = (token: string): string[] => [
  '',
  'x',
  token.slice(0, -1),
  `${token}x`,
  token.replace(/.$/, (last) => (last === 'a' ? 'b' : 'a')),
  token.toUpperCase() === token ? token.toLowerCase() : token.toUpperCase(),
  ` ${token}`,
  `${token} `,
  `Bearer ${token}`,
  token.slice(0, 31),
];

describe('the first-run page', () => {
  it('sends the right token on to a new enrollment link, and keeps and shows nothing of it', async () => {
    const hub = await startAttackHub();
    const page = await hub.open(START);
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control') ?? '').toContain('no-store');
    expect(await page.text()).toContain(`action="${START}"`);

    const right = await seen(await send(hub, SETUP_TOKEN));
    expect(right.status).toBe(303);
    expect(right.body).toBe('');
    expect(right.location ?? '').toMatch(/^\/owner\/enroll\/[A-Za-z0-9_-]+$/);
    // The link it leads to is the hub's own, and it works.
    expect((await hub.open(right.location ?? '/')).status).toBe(200);
    // The store keeps nothing of the token.
    const stored = JSON.stringify([await hub.store.kvList('', hub.clock.now, { limit: 1000 }), await hub.store.readLog()]);
    expect(stored).not.toContain(SETUP_TOKEN);
  });

  it('gives every wrong token the same sentence and no Location, too long ones too', async () => {
    const hub = await startAttackHub();
    const before = await kept(hub);
    const wrong = await seen(await send(hub, 'not-the-token', { address: '198.51.100.1' }));
    expect(wrong.status).toBe(403);
    expect(wrong.location).toBeNull();
    expect(wrong.body).toContain('That did not work. Check the setup token and try again.');

    let address = 1;
    const from = () => `198.51.100.${String((address += 1))}`;
    for (const token of near(SETUP_TOKEN)) {
      expect(await seen(await send(hub, token, { address: from() })), JSON.stringify(token.slice(0, 40))).toEqual(wrong);
    }
    // No token field, the token under another name, twice with a wrong one first,
    // in the address, or in the header the other setup routes take.
    const elsewhere: [string, Send][] = [
      ['no field', { body: '' }],
      ['another name', { body: new URLSearchParams({ setup_token: SETUP_TOKEN }).toString() }],
      ['wrong first', { body: `token=wrong&token=${encodeURIComponent(SETUP_TOKEN)}` }],
      ['in the address', { body: '', path: `${START}?token=${encodeURIComponent(SETUP_TOKEN)}` }],
      ['in the header', { body: 'token=wrong', headers: { authorization: `Bearer ${SETUP_TOKEN}` } }],
    ];
    for (const [what, options] of elsewhere) {
      const response = await send(hub, undefined, { ...options, address: from() });
      const body = await response.text();
      expect([response.status, body, response.headers.get('location')], what).toEqual([403, wrong.body, null]);
    }
    // Too long to be read: 413, in the same words.
    for (const length of [4 * 1024, 64 * 1024]) {
      const long = await seen(await send(hub, 'x'.repeat(length), { address: from() }));
      expect([long.status, long.body, long.location]).toEqual([413, wrong.body, null]);
    }
    expect(await kept(hub)).toBe(before);
  });

  it('limits tries before it looks at the token: past the limit, even the right one gets 429', async () => {
    const hub = await startAttackHub();
    const address = '192.0.2.10';
    for (let n = 0; n < 20; n += 1) expect((await send(hub, `guess-${String(n)}`, { address })).status).toBe(403);
    const response = await send(hub, SETUP_TOKEN, { address });
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    const limited = await seen(response);
    expect([limited.status, limited.location]).toEqual([429, null]);
    expect(limited.body).toContain('Too many tries.');

    // Another address still has its tries, and after ten minutes so does this one.
    expect((await send(hub, SETUP_TOKEN, { address: '192.0.2.11' })).status).toBe(303);
    hub.clock.now += 10 * 60 * 1000 + 1;
    expect((await send(hub, SETUP_TOKEN, { address })).status).toBe(303);
  });

  it('limits tries for the whole hub too, from any number of addresses', async () => {
    const hub = await startAttackHub();
    for (let n = 0; n < 200; n += 1) {
      const address = `10.${String(Math.floor(n / 250))}.${String(n % 250)}.9`;
      expect((await send(hub, 'guess', { address })).status).toBe(403);
    }
    const limited = await seen(await send(hub, SETUP_TOKEN, { address: '192.0.2.99' }));
    expect([limited.status, limited.location]).toEqual([429, null]);
  });

  it('refuses a form from any other page, or a body that is not the form, before it counts a try', async () => {
    const hub = await startAttackHub();
    const before = await kept(hub);
    const address = '192.0.2.20';
    const refusals: [string, Send][] = [
      ['no Origin', { origin: null }],
      ['Origin "null"', { origin: 'null' }],
      ['a foreign origin', { origin: 'https://evil.example' }],
      ['a suffix lookalike', { origin: `${ORIGIN}.evil.example` }],
      ['another scheme', { origin: ORIGIN.replace('http:', 'https:') }],
      ['another port', { origin: `${ORIGIN}:8787` }],
      ['JSON', { type: 'application/json', body: JSON.stringify({ token: SETUP_TOKEN }) }],
      ['plain text', { type: 'text/plain' }],
      ['no content type', { type: null }],
      ['a multipart form', { body: multipart({ token: SETUP_TOKEN }) }],
    ];
    const answers = new Set<string>();
    // Each one many times over: a page elsewhere uses up none of the tries.
    for (let round = 0; round < 3; round += 1) {
      for (const [what, options] of refusals) {
        const refused = await seen(await send(hub, SETUP_TOKEN, { ...options, address }));
        expect([refused.status, refused.location], what).toEqual([403, null]);
        expect(refused.body, what).toContain('Open this page on the hub itself and try again.');
        answers.add(refused.body);
      }
    }
    expect(answers.size).toBe(1);
    expect(await kept(hub)).toBe(before);
    expect((await send(hub, SETUP_TOKEN, { address })).status).toBe(303);
  });

  it('once a passkey exists, adds no other: 409 only for the right token, the same 403 for any other', async () => {
    const hub = await startAttackHub();
    const wrongBefore = await seen(await send(hub, 'not-the-token', { address: '198.51.100.40' }));
    await hub.signInOwner();
    const before = await kept(hub);

    const owned = await seen(await send(hub, SETUP_TOKEN, { address: '198.51.100.41' }));
    expect([owned.status, owned.location]).toEqual([409, null]);
    expect(owned.body).toContain('This hub already has its owner');
    // A stranger cannot tell the hub has an owner: a wrong token gets what it
    // got before the passkey, word for word.
    let address = 41;
    for (const token of ['not-the-token', ...near(SETUP_TOKEN)]) {
      address += 1;
      expect(await seen(await send(hub, token, { address: `198.51.100.${String(address)}` }))).toEqual(wrongBefore);
    }
    // No enrollment link was made.
    expect(await kept(hub)).toBe(before);
  });
});

describe('the first-run page without setup', () => {
  for (const [what, token] of [
    ['no setup token', undefined],
    ['a setup token under 32 characters', 'owner-token-only-31-characters!'],
  ] as const) {
    it(`with ${what}, is the same 404 as a path that was never there`, async () => {
      const hub = await startAttackHub({ setupToken: token });
      const before = await hub.snapshot();
      const never = await hub.open('/setup/never-was');
      const expected = [never.status, await never.text()];
      expect(expected[0]).toBe(404);
      const get = await hub.open(START);
      expect([get.status, await get.text()]).toEqual(expected);
      for (const given of [token ?? SETUP_TOKEN, SETUP_TOKEN, '']) {
        const posted = await send(hub, given);
        expect([posted.status, await posted.text(), posted.headers.get('location')]).toEqual([...expected, null]);
      }
      expect(await hub.snapshot()).toBe(before);
    });
  }
});

describe('the other setup routes', () => {
  it('still take the token only in the header, and never from a web page', async () => {
    const hub = await startAttackHub();
    const before = await kept(hub);
    const form = new URLSearchParams({ token: SETUP_TOKEN }).toString();
    const formHeaders = { 'content-type': 'application/x-www-form-urlencoded' };

    // The token in a form, from the hub's own page or from no page.
    for (const origin of [ORIGIN, undefined]) {
      const headers = { ...formHeaders, ...(origin === undefined ? {} : { origin }) };
      const link = await hub.open('/setup/owner-link', { method: 'POST', headers, body: form });
      expect(link.status, String(origin)).toBe(origin === undefined ? 401 : 403);
      expect(link.headers.get('location')).toBeNull();
    }
    // The token in the header, but from a web page, even the hub's own.
    for (const origin of [ORIGIN, 'https://evil.example', 'null']) {
      const headers = { authorization: `Bearer ${SETUP_TOKEN}`, origin };
      expect((await hub.open('/setup/owner-link', { method: 'POST', headers })).status, origin).toBe(403);
      expect((await hub.open('/setup/rules', { headers })).status, origin).toBe(403);
      expect((await hub.open('/setup/rules', { method: 'PUT', headers, body: 'bots: {}' })).status, origin).toBe(403);
    }
    expect(await kept(hub)).toBe(before);
  });
});
