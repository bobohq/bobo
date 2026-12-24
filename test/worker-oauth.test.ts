// OAuth sign-in for bots, on the hub as it is deployed: the Worker, its
// Durable Object and the real OAuth library, in the local Workers runtime.
// A test plays the bot's app, the owner's browser and the owner, who signs
// in with a software passkey. Nothing leaves this machine.
//
// What must hold: a bot finds out how to sign in from the hub itself; only
// the owner, signed in, connects an app, and says which bot it is; the token
// stands for that bot and nothing else, for this hub only; PKCE is required;
// a code works once; the owner can end a connection; a static key still
// passes the same gate; and registering and connecting are rate limited.
//
// Registering and opening the connect page are counted per client address.
// Every request here comes from an address of its own, as `cf-connecting-ip`
// says, unless a test names one, so that the limit is met only where a test
// means to meet it.

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NO_KEY_IN_USE } from '../src/hub/keys';
import { call } from './helpers/hub';
import { softPasskey } from './helpers/passkey';
import { startWorkers, type RunningWorkers } from './helpers/worker';

const TOKEN = 'test-setup-token-0123456789abcdef-0123456789';
const REDIRECT = 'https://bot.example/callback';

const RULES = `bots:
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true }
  finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true }
  muse: { reads_untrusted: true, holds_sensitive: false, acts_outside: true }
rules:
  - from: calendar
    to: finance
    topics: [budget-check]
    decision: allow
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
  let address = 0;
  workers = {
    ...started,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (!headers.has('cf-connecting-ip')) {
        address += 1;
        headers.set('cf-connecting-ip', `10.${String(Math.floor(address / 250))}.${String(address % 250)}.1`);
      }
      return started.fetch(input, { ...init, headers });
    },
  };
  origin = workers.url.origin;
  expect((await setup('/setup/rules', { method: 'PUT', body: RULES })).status).toBe(200);

  // The owner adds a passkey and is signed in.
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
  const added = await post(path, { credential: await passkey.register(asked.options, origin) });
  owner = cookiesOf(added);
  expect(owner).toMatch(/^__Host-bobo-owner=bobo_/);
}, 60_000);

afterAll(async () => {
  await workers.close();
});

/** The bot's app asks to register itself. */
const askToRegister = (redirect = REDIRECT, headers: Record<string, string> = {}) =>
  workers.fetch('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      client_name: 'Muse',
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });

/** The bot's app registers itself. */
async function register(redirect = REDIRECT): Promise<string> {
  const response = await askToRegister(redirect);
  expect(response.status).toBe(201);
  const { client_id } = (await response.json()) as { client_id: string };
  return client_id;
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

/** The owner opens the page in the browser the app sent them to, and answers it. */
async function consent(
  url: string,
  answer: Record<string, string>,
  as: { cookie?: string; origin?: string } = {},
): Promise<Response> {
  const cookie = as.cookie ?? owner;
  const page = await workers.fetch(url, { headers: { cookie }, redirect: 'manual' });
  expect(page.status).toBe(200);
  const handle = /name="handle" value="([^"]+)"/.exec(await page.text())?.[1] ?? '';
  return workers.fetch('/authorize', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: as.origin ?? origin,
      cookie: [cookie, cookiesOf(page)].filter((part) => part !== '').join('; '),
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

async function bot(bearer: string): Promise<Client> {
  const client = new Client(
    { name: 'simulated-bot', version: '0.0.0' },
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

/** A whole sign-in, as `bot`: returns the token response. */
async function connectAs(name: string): Promise<{ access_token: string; refresh_token: string; client: string }> {
  const client = await register();
  const { verifier, challenge } = await pkce();
  const approved = await consent(authorizeUrl(client, challenge), { decision: 'connect', bot: name });
  expect(approved.status).toBe(302);
  const code = new URL(approved.headers.get('location') ?? '').searchParams.get('code') ?? '';
  const response = await token({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    client_id: client,
    redirect_uri: REDIRECT,
    resource: `${origin}/mcp`,
  });
  expect(response.status).toBe(200);
  const tokens = (await response.json()) as { access_token: string; refresh_token: string };
  return { ...tokens, client };
}

describe('OAuth on the Workers runtime: finding the way in', () => {
  it('tells a bot without a token where to sign in', async () => {
    const response = await workers.fetch('/mcp', { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it('publishes the resource and the authorization server, with PKCE S256 only', async () => {
    const resource = (await (await workers.fetch('/.well-known/oauth-protected-resource/mcp')).json()) as Record<string, unknown>;
    expect(resource).toMatchObject({ resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: 'bobo' });
    const server = (await (await workers.fetch('/.well-known/oauth-authorization-server')).json()) as Record<string, unknown>;
    expect(server).toMatchObject({
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['mcp'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
  });
});

describe('OAuth on the Workers runtime: connecting a bot', () => {
  it('connects an app as the bot the owner picks, and its token stands for that bot', async () => {
    const client = await register();
    const { verifier, challenge } = await pkce();
    const url = authorizeUrl(client, challenge);

    // Not signed in: to the sign-in, and back to this very request.
    const unsigned = await workers.fetch(url, { redirect: 'manual' });
    expect(unsigned.status).toBe(303);
    const signIn = new URL(unsigned.headers.get('location') ?? '', origin);
    expect(signIn.pathname).toBe('/owner/sign-in');
    expect(signIn.searchParams.get('next')).toBe(url);

    const page = await workers.fetch(url, { headers: { cookie: owner } });
    const html = await page.text();
    expect(html).toContain('<dd>Muse</dd>');
    expect(html).toContain('<dd>bot.example</dd>');
    expect([...html.matchAll(/name="bot" value="([^"]+)"/g)].map((match) => match[1])).toEqual(['calendar', 'finance', 'muse']);

    const approved = await consent(url, { decision: 'connect', bot: 'muse' });
    expect(approved.status).toBe(302);
    const back = new URL(approved.headers.get('location') ?? '');
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('state-1');
    expect(back.searchParams.get('iss')).toBe(origin);
    const code = back.searchParams.get('code') ?? '';

    const exchange = {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: client,
      redirect_uri: REDIRECT,
      resource: `${origin}/mcp`,
    };
    const tokens = await token(exchange);
    expect(tokens.status).toBe(200);
    const body = (await tokens.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ token_type: 'bearer', expires_in: 3600, scope: 'mcp', resource: `${origin}/mcp` });

    // The token is muse, whom the owner picked; muse had no key before.
    const muse = await bot(String(body['access_token']));
    expect(await call(muse, 'whoami')).toMatchObject({ id: 'muse', facts: { reads_untrusted: true } });
    await muse.close();

    // The code works once. Used again, it is refused, and the grant it bought ends.
    expect((await token(exchange)).status).toBe(400);
    await expect(bot(String(body['access_token']))).rejects.toThrow();
  });

  it('requires PKCE with S256, this hub as the resource, and the right verifier', async () => {
    const client = await register();
    const { verifier, challenge } = await pkce();
    for (const extra of [{ code_challenge_method: 'plain' }, { resource: 'https://elsewhere.example/mcp' }]) {
      const refused = await workers.fetch(authorizeUrl(client, challenge, extra), {
        headers: { cookie: owner },
        redirect: 'manual',
      });
      expect(refused.status, JSON.stringify(extra)).toBe(302);
      expect(new URL(refused.headers.get('location') ?? '').searchParams.get('error')).toMatch(/invalid_request|invalid_target/);
    }
    const noPkce = authorizeUrl(client, challenge).replace(/&code_challenge=[^&]+/, '');
    expect((await workers.fetch(noPkce, { headers: { cookie: owner }, redirect: 'manual' })).status).toBe(302);

    const approved = await consent(authorizeUrl(client, challenge), { decision: 'connect', bot: 'calendar' });
    const code = new URL(approved.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const base = { grant_type: 'authorization_code', code, client_id: client, redirect_uri: REDIRECT };
    expect((await token({ ...base, code_verifier: `${verifier}x` })).status).toBe(400);
    expect((await token(base)).status).toBe(400);
  });

  it('sends an app the owner refuses away with access_denied, and connects nothing', async () => {
    const client = await register();
    const { challenge } = await pkce();
    const refused = await consent(authorizeUrl(client, challenge), { decision: 'refuse' });
    expect(refused.status).toBe(302);
    const back = new URL(refused.headers.get('location') ?? '');
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('iss')).toBe(origin);
    expect(back.searchParams.get('code')).toBeNull();
  });

  it('lets no one else answer for the owner', async () => {
    const client = await register();
    const { challenge } = await pkce();
    const url = authorizeUrl(client, challenge);
    // A page opened by the owner, answered without the owner's session or from another site.
    const page = await workers.fetch(url, { headers: { cookie: owner } });
    const handle = /name="handle" value="([^"]+)"/.exec(await page.text())?.[1] ?? '';
    const consentCookie = cookiesOf(page);
    const answer = (headers: Record<string, string>) =>
      workers.fetch('/authorize', {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams({ handle, decision: 'connect', bot: 'finance' }).toString(),
      });
    expect((await answer({ origin, cookie: consentCookie })).status).toBe(403);
    expect((await answer({ origin: 'https://evil.example', cookie: `${owner}; ${consentCookie}` })).status).toBe(403);
    // Without the browser's own consent cookie, the library refuses it.
    expect((await answer({ origin, cookie: owner })).status).toBe(400);
    // From the page, with the owner's session and the browser's cookie, the same answer works:
    // what was missing above was the owner, the hub's own page, or the browser.
    expect((await answer({ origin, cookie: `${owner}; ${consentCookie}` })).status).toBe(302);
  });

  it('connects an app only as a bot the rule file lists', async () => {
    const client = await register();
    const { challenge } = await pkce();
    const refused = await consent(authorizeUrl(client, challenge), { decision: 'connect', bot: 'grok' });
    expect(refused.status).toBe(400);
    expect(refused.headers.get('location')).toBeNull();
  });
});

describe('OAuth on the Workers runtime: staying connected, and ending it', () => {
  it('refreshes a token for the same bot, and nothing more', async () => {
    const first = await connectAs('calendar');
    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: first.client });
    expect(refreshed.status).toBe(200);
    const body = (await refreshed.json()) as { access_token: string; refresh_token: string; resource: string };
    expect(body.resource).toBe(`${origin}/mcp`);
    const calendar = await bot(body.access_token);
    expect(await call(calendar, 'whoami')).toMatchObject({ id: 'calendar' });
    await calendar.close();
    // Not for another resource.
    const elsewhere = await token({
      grant_type: 'refresh_token',
      refresh_token: body.refresh_token,
      client_id: first.client,
      resource: 'https://elsewhere.example/mcp',
    });
    expect(elsewhere.status).toBe(400);
  });

  it('ends every connection of a bot when the owner disconnects it, and only that bot\'s', async () => {
    // Earlier tests connected finance too: start from none.
    expect((await setup('/setup/bots/finance/disconnect', { method: 'POST' })).status).toBe(200);
    const one = await connectAs('finance');
    const two = await connectAs('finance');
    const other = await connectAs('calendar');
    const answer = await setup('/setup/bots/finance/disconnect', { method: 'POST' });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ bot: 'finance', disconnected: 2 });
    for (const gone of [one, two]) {
      await expect(bot(gone.access_token)).rejects.toThrow();
      expect((await token({ grant_type: 'refresh_token', refresh_token: gone.refresh_token, client_id: gone.client })).status).toBe(400);
    }
    const calendar = await bot(other.access_token);
    expect(await call(calendar, 'whoami')).toMatchObject({ id: 'calendar' });
    await calendar.close();
    // Only with the setup token.
    expect((await workers.fetch('/setup/bots/calendar/disconnect', { method: 'POST' })).status).toBe(401);
  });

  it('still lets a bot in with its static key, through the same gate', async () => {
    const { key } = (await (await setup('/setup/bots/calendar/key', { method: 'POST' })).json()) as { key: string };
    const calendar = await bot(key);
    expect(await call(calendar, 'whoami')).toMatchObject({ id: 'calendar' });
    await calendar.close();
    // The real key with its last character changed: always a different key, of the same length.
    const wrongKey = `${key.slice(0, -1)}${key.endsWith('0') ? '1' : '0'}`;
    expect(wrongKey).not.toBe(key);
    const wrong = await workers.fetch('/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${wrongKey}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('www-authenticate')).toContain('resource_metadata=');
    // In plain words, the same for a key that was replaced and one that never was.
    const said = await wrong.text();
    expect(JSON.parse(said)).toEqual({ error: 'invalid_token', error_description: NO_KEY_IN_USE });
    const never = await workers.fetch('/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer never-a-key', 'content-type': 'application/json' },
      body: '{}',
    });
    expect([never.status, await never.text()]).toEqual([401, said]);
  });

  it('keeps a browser off the MCP endpoint, whatever its credential', async () => {
    const { access_token } = await connectAs('muse');
    const response = await workers.fetch('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${access_token}`,
        origin: 'https://evil.example',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(403);
  });
});

describe('OAuth on the Workers runtime: rate limits', () => {
  it('limits registering and opening the connect page, for each address', async () => {
    const from = { 'cf-connecting-ip': '203.0.113.7' };
    for (let n = 0; n < 19; n += 1) expect((await askToRegister(REDIRECT, from)).status).toBe(201);
    const client = (await (await askToRegister(REDIRECT, from)).json()) as { client_id: string };
    const { challenge } = await pkce();

    const refused = await askToRegister(REDIRECT, from);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({ error: 'temporarily_unavailable' });
    const page = await workers.fetch(authorizeUrl(client.client_id, challenge), { headers: { ...from, cookie: owner } });
    expect(page.status).toBe(429);

    // Another address is not held back by this one.
    expect((await askToRegister()).status).toBe(201);
    const other = await workers.fetch(authorizeUrl(client.client_id, challenge), { headers: { cookie: owner } });
    expect(other.status).toBe(200);
  });
});

describe('OAuth on the Workers runtime: the MCP SDK client', () => {
  it('finds the way in, registers itself and signs in, with nothing but a browser to play', async () => {
    const saved: Record<string, unknown> = {};
    const redirectUrl = 'http://127.0.0.1:9999/callback';
    const provider = {
      get redirectUrl() {
        return redirectUrl;
      },
      get clientMetadata() {
        return {
          client_name: 'SDK client',
          redirect_uris: [redirectUrl],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        };
      },
      clientInformation: () => saved['client'],
      saveClientInformation: (client: unknown) => void (saved['client'] = client),
      tokens: () => saved['tokens'],
      saveTokens: (tokens: unknown) => void (saved['tokens'] = tokens),
      redirectToAuthorization: (url: URL) => void (saved['url'] = url),
      saveCodeVerifier: (verifier: string) => void (saved['verifier'] = verifier),
      codeVerifier: () => saved['verifier'],
      saveDiscoveryState: (state: unknown) => void (saved['discovery'] = state),
      discoveryState: () => saved['discovery'],
    };
    const through = (input: string | URL | Request, init?: RequestInit) =>
      workers.fetch(input instanceof Request ? input.url : input, init);
    const open = () => {
      const client = new Client({ name: 'sdk-client', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
      const transport = new StreamableHTTPClientTransport(new URL('/mcp', workers.url), {
        authProvider: provider as never,
        fetch: through,
      });
      return { client, transport, connected: client.connect(transport).then(() => true, (error: unknown) => error) };
    };

    const first = open();
    expect(await first.connected).not.toBe(true);
    const url = saved['url'] as URL;
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('resource')).toBe(`${origin}/mcp`);

    // The browser and the owner.
    const approved = await consent(url.pathname + url.search, { decision: 'connect', bot: 'calendar' });
    const callback = new URL(approved.headers.get('location') ?? '');
    expect(callback.searchParams.get('iss')).toBe(origin);
    await first.transport.finishAuth(callback.searchParams);

    const second = open();
    expect(await second.connected).toBe(true);
    expect(await call(second.client, 'whoami')).toMatchObject({ id: 'calendar' });
    await second.client.close();
  });
});
