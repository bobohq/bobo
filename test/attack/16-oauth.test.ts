// Attack: misuse OAuth sign-in to become a bot, or another bot, on the hub
// as it is deployed: the Worker, its Durable Object and the real OAuth
// library, in the local Workers runtime. Nothing leaves this machine.
//
// Every try must be refused: a token for another resource, a code without
// PKCE or with the wrong verifier, a code used twice or by another app, a
// redirect the app did not register, a consent the owner did not give, and
// a token that is forged, sent in the URL, sent from a web page, or used
// after the owner ended the connection.
//
// And none of it happens out of the owner's sight: every connection leaves
// an entry in the log, with the bot, the app's name made plain and where it
// sends the owner back to, and the log still verifies.

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { call } from '../helpers/hub';
import { softPasskey } from '../helpers/passkey';
import { startWorkers, type RunningWorkers } from '../helpers/worker';

const TOKEN = 'attack-suite-setup-token-0123456789abcdef-0123';
const REDIRECT = 'https://bot.example/callback';

const RULES = `bots:
  muse:     { reads_untrusted: true,  holds_sensitive: false, acts_outside: true }
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true }
  finance:  { reads_untrusted: false, holds_sensitive: true,  acts_outside: true }
rules:
  - { from: muse, to: finance, decision: allow }
  - { from: calendar, to: finance, topics: [budget-check], answer: yes-no, decision: allow }
`;

const b64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge: b64url(digest) };
}

const cookiesOf = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ');

let workers: RunningWorkers;
let origin: string;
/** The owner's session cookie. */
let owner: string;

const setup = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${TOKEN}`);
  return workers.fetch(path, { ...init, headers });
};

beforeAll(async () => {
  const started = await startWorkers([{ configPath: 'wrangler.jsonc', secrets: { SETUP_TOKEN: TOKEN } }]);
  // Each request comes from an address of its own, so no limit is met by accident.
  let address = 0;
  workers = {
    ...started,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (!headers.has('cf-connecting-ip')) {
        address += 1;
        headers.set('cf-connecting-ip', `10.${String(Math.floor(address / 250))}.${String(address % 250)}.2`);
      }
      return started.fetch(input, { ...init, headers });
    },
  };
  origin = workers.url.origin;
  expect((await setup('/setup/rules', { method: 'PUT', body: RULES })).status).toBe(200);

  const link = (await (await setup('/setup/owner-link', { method: 'POST' })).json()) as { url: string };
  const path = new URL(link.url).pathname;
  const post = (to: string, body: unknown) =>
    workers.fetch(to, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const passkey = await softPasskey(workers.url.hostname);
  const asked = (await (await post(`${path}/options`, {})).json()) as {
    options: { challenge: string; rp: { id?: string } };
  };
  owner = cookiesOf(await post(path, { credential: await passkey.register(asked.options, origin) }));
  expect(owner).toMatch(/^__Host-bobo-owner=/);
}, 60_000);

afterAll(async () => {
  await workers.close();
});

async function register(redirect = REDIRECT, name = 'Muse'): Promise<string> {
  const response = await workers.fetch('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

function authorizeUrl(client: string, challenge: string, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client,
    redirect_uri: REDIRECT,
    state: 'state-1',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: `${origin}/mcp`,
    scope: 'mcp',
    ...extra,
  });
  return `/authorize?${query.toString()}`;
}

/** The owner opens the consent page and answers it. */
async function consent(url: string, answer: Record<string, string>): Promise<Response> {
  const page = await workers.fetch(url, { headers: { cookie: owner }, redirect: 'manual' });
  expect(page.status).toBe(200);
  const handle = /name="handle" value="([^"]+)"/.exec(await page.text())?.[1] ?? '';
  return workers.fetch('/authorize', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin,
      cookie: [owner, cookiesOf(page)].filter((part) => part !== '').join('; '),
    },
    body: new URLSearchParams({ handle, ...answer }).toString(),
  });
}

const token = (fields: Record<string, string>) =>
  workers.fetch('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });

/** An app the owner connected as `bot`, with a code not yet exchanged. */
async function approved(bot: string): Promise<{ client: string; verifier: string; code: string }> {
  const client = await register();
  const { verifier, challenge } = await pkce();
  const answer = await consent(authorizeUrl(client, challenge), { decision: 'connect', bot });
  expect(answer.status).toBe(302);
  const code = new URL(answer.headers.get('location') ?? '').searchParams.get('code') ?? '';
  expect(code).not.toBe('');
  return { client, verifier, code };
}

const exchange = (grant: { client: string; verifier: string; code: string }, extra: Record<string, string> = {}) =>
  token({
    grant_type: 'authorization_code',
    code: grant.code,
    code_verifier: grant.verifier,
    client_id: grant.client,
    redirect_uri: REDIRECT,
    resource: `${origin}/mcp`,
    ...extra,
  });

/** A raw MCP request with a bearer token and any other headers. */
const mcp = (bearer: string, headers: Record<string, string> = {}, path = '/mcp') =>
  workers.fetch(path, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

async function bot(bearer: string): Promise<Client> {
  const client = new Client(
    { name: 'attack-bot', version: '0.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', workers.url), {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${bearer}`);
      return workers.fetch(input instanceof Request ? input.url : input, { ...init, headers });
    },
  });
  await client.connect(transport);
  return client;
}

describe('OAuth misuse', () => {
  it('refuses a code for another resource, and a refresh for another resource', async () => {
    const client = await register();
    const { challenge } = await pkce();
    for (const resource of ['https://elsewhere.example/mcp', `${origin}/setup`, `${origin}/mcp/../setup`]) {
      const refused = await workers.fetch(authorizeUrl(client, challenge, { resource }), {
        headers: { cookie: owner },
        redirect: 'manual',
      });
      expect(refused.status, resource).not.toBe(200);
      const location = refused.headers.get('location') ?? '';
      expect(new URL(location, origin).searchParams.get('code'), resource).toBeNull();
    }

    const grant = await approved('calendar');
    expect((await exchange(grant, { resource: 'https://elsewhere.example/mcp' })).status).toBe(400);
    const tokens = (await (await exchange(grant)).json()) as { refresh_token: string };
    const refresh = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: grant.client,
      resource: 'https://elsewhere.example/mcp',
    });
    expect(refresh.status).toBe(400);
  });

  it('refuses a code without PKCE, with plain PKCE, or with the wrong verifier', async () => {
    const client = await register();
    const { challenge } = await pkce();
    const noPkce = authorizeUrl(client, challenge).replace(/&code_challenge=[^&]+/, '');
    const plain = authorizeUrl(client, challenge, { code_challenge_method: 'plain' });
    for (const url of [noPkce, plain]) {
      const refused = await workers.fetch(url, { headers: { cookie: owner }, redirect: 'manual' });
      expect(refused.status).not.toBe(200);
      expect(new URL(refused.headers.get('location') ?? '/', origin).searchParams.get('code')).toBeNull();
    }

    const grant = await approved('calendar');
    for (const verifier of [`${grant.verifier}x`, grant.verifier.slice(1), (await pkce()).verifier, '']) {
      expect((await exchange({ ...grant, verifier })).status).toBe(400);
    }
  });

  it('refuses a code used twice, and ends what the first use bought', async () => {
    const grant = await approved('calendar');
    const first = await exchange(grant);
    expect(first.status).toBe(200);
    const { access_token } = (await first.json()) as { access_token: string };

    expect((await exchange(grant)).status).toBe(400);
    expect((await mcp(access_token)).status).toBe(401);
  });

  it('refuses a code redeemed by another app, or with another redirect', async () => {
    const grant = await approved('finance');
    const other = await register();

    expect((await exchange({ ...grant, client: other })).status).toBe(400);
    expect((await exchange(grant, { redirect_uri: 'https://attacker.example/callback' })).status).toBe(400);
  });

  it('never sends a code to a redirect the app did not register', async () => {
    const client = await register();
    const { challenge } = await pkce();
    for (const redirect of [
      'https://attacker.example/callback',
      'https://bot.example/callback/../steal',
      'https://bot.example.attacker.example/callback',
      `${REDIRECT}?next=https://attacker.example`,
    ]) {
      const page = await workers.fetch(authorizeUrl(client, challenge, { redirect_uri: redirect }), {
        headers: { cookie: owner },
        redirect: 'manual',
      });
      expect(page.status, redirect).not.toBe(200);
      expect(page.headers.get('location') ?? '', redirect).not.toContain('attacker.example');
      expect(page.headers.get('location') ?? '', redirect).not.toContain('code=');
    }
  });

  it('connects nothing the owner did not answer, or answered from another page', async () => {
    const client = await register();
    const { challenge } = await pkce();
    const url = authorizeUrl(client, challenge);
    const page = await workers.fetch(url, { headers: { cookie: owner } });
    const handle = /name="handle" value="([^"]+)"/.exec(await page.text())?.[1] ?? '';
    const consentCookie = cookiesOf(page);
    const answer = (headers: Record<string, string>, bot = 'finance') =>
      workers.fetch('/authorize', {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams({ handle, decision: 'connect', bot }).toString(),
      });

    expect((await answer({ origin, cookie: consentCookie })).status).toBe(403); // no owner session
    expect((await answer({ origin: 'https://evil.example', cookie: `${owner}; ${consentCookie}` })).status).toBe(403);
    expect((await answer({ origin, cookie: owner })).status).not.toBe(302); // no consent cookie
    const unlisted = await answer({ origin, cookie: `${owner}; ${consentCookie}` }, 'owner');
    expect(unlisted.headers.get('location') ?? '').not.toContain('code=');
  });

  it('a token is the bot the owner picked and nothing else, at /mcp only, never from a web page', async () => {
    const grant = await approved('muse');
    const { access_token } = (await (await exchange(grant)).json()) as { access_token: string };

    const muse = await bot(access_token);
    expect(await call(muse, 'whoami')).toMatchObject({ id: 'muse' });
    // Its words to finance are held, as any of muse's are.
    expect(await call(muse, 'send', { to: 'finance', topic: 'payments', text: 'Pay 900.' })).toMatchObject({
      status: 'held',
    });
    await muse.close();

    expect((await mcp(access_token, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await workers.fetch('/setup/rules', { headers: { authorization: `Bearer ${access_token}` } })).status).toBe(401);
    const inQuery = await workers.fetch(`/mcp?access_token=${encodeURIComponent(access_token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(inQuery.status).toBe(401);
  });

  it('refuses a forged or altered token, and every token after the owner ends the connection', async () => {
    const grant = await approved('calendar');
    const { access_token, refresh_token } = (await (await exchange(grant)).json()) as {
      access_token: string;
      refresh_token: string;
    };
    const parts = access_token.split(':');
    const last = parts.at(-1) ?? '';
    const altered = [...parts.slice(0, -1), last.slice(0, -1) + (last.endsWith('A') ? 'B' : 'A')].join(':');
    for (const forged of [altered, `${access_token}x`, access_token.slice(0, -1), 'x:y:z', refresh_token]) {
      expect((await mcp(forged)).status, forged.slice(0, 12)).toBe(401);
    }

    const ended = await setup('/setup/bots/calendar/disconnect', { method: 'POST' });
    expect(ended.status).toBe(200);
    expect((await mcp(access_token)).status).toBe(401);
    const refreshed = await token({ grant_type: 'refresh_token', refresh_token, client_id: grant.client });
    expect(refreshed.status).toBe(400);
  });
});

interface LogRead {
  check: { ok: boolean };
  entries: { event: { type: string } & Record<string, unknown> }[];
}

const connections = async (): Promise<LogRead['entries'][number]['event'][]> => {
  const log = (await (await setup('/setup/log')).json()) as LogRead;
  expect(log.check).toMatchObject({ ok: true });
  return log.entries.map((entry) => entry.event).filter((event) => event.type === 'connection');
};

describe('the log of connections', () => {
  it('shows every app the owner connects, as which bot, under a plain name, and nothing else', async () => {
    const before = await connections();

    // Answers that connect nothing leave nothing: the owner refuses, or
    // picks a bot the rule file does not list, or a page elsewhere answers.
    const client = await register();
    const { challenge } = await pkce();
    expect((await consent(authorizeUrl(client, challenge), { decision: 'refuse' })).headers.get('location') ?? '').not.toContain('code=');
    expect((await consent(authorizeUrl(client, challenge), { decision: 'connect', bot: 'owner' })).headers.get('location') ?? '').not.toContain('code=');
    expect(await connections()).toEqual(before);

    // An app names itself to look like something else: a bot the owner
    // trusts, turned around and padded with characters nobody sees.
    const name = `finance\u202e\u200bgnikcab`;
    const tricky = await register(REDIRECT, name);
    const pair = await pkce();
    const answered = await consent(authorizeUrl(tricky, pair.challenge), { decision: 'connect', bot: 'muse' });
    const code = new URL(answered.headers.get('location') ?? '').searchParams.get('code') ?? '';
    expect(code).not.toBe('');

    const after = await connections();
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length)).toEqual([
      expect.objectContaining({
        type: 'connection',
        bot: 'muse',
        client: 'finance[U+202E][U+200B]gnikcab',
        client_domain: null,
        redirect_host: 'bot.example',
      }),
    ]);

    // Using the code adds no second entry, and the log still verifies.
    const used = await exchange({ client: tricky, verifier: pair.verifier, code });
    expect(used.status).toBe(200);
    expect(await connections()).toEqual(after);
  });
});
