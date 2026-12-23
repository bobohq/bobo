// The owner signs in with a passkey: Face ID, a fingerprint or the screen
// lock of their phone. There is no password. The hub has one owner, who may
// keep a passkey on more than one device.
//
//   GET  /owner                     -> signed in: says so, with a way out. Not: to sign-in
//   GET  /owner/enroll/:token       -> the page that adds a passkey. Changes nothing
//   POST /owner/enroll/:token/options
//   POST /owner/enroll/:token       -> adds the passkey, once, and signs the owner in
//   GET  /owner/sign-in             -> the sign-in page
//   POST /owner/sign-in/options
//   POST /owner/sign-in             -> signs the owner in
//   POST /owner/sign-out
//
// A passkey is added only through an enrollment link: one-time, for 15
// minutes, made by whoever holds the setup token (on Workers) or printed when
// the hub starts (on Node). Opening it changes nothing; only the passkey
// prompt and the POST that follows it do.
//
// Passkeys are checked by SimpleWebAuthn, not by code of the hub's. Every
// challenge is the hub's, used once, for 5 minutes. A passkey must verify the
// user (face, finger or screen lock), and must have been made for this
// hub's address: a passkey for another site, or a response made on another
// site, is refused.
//
// Signing in starts a session of one hour, kept as a hash in the store and
// carried by a `__Host-` cookie that script cannot read. The POST routes
// take JSON only, and only from a page of the hub itself.

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { except } from 'hono/combine';

import { sha256Hex, type Store } from '../store';
import { PRODUCT_NAME } from './brand';
import { generateKey } from './keys';
import {
  deadLinkPage,
  enrollPage,
  OWNER_PAGE_HEADERS,
  signedInPage,
  signInPage,
} from './owner-page';
import { FORM_PAGE_HEADERS } from './page';
import { DEFAULT_RATE_LIMITS, takeOpen, tooMany, type RateLimits } from './rate';

export const OWNER_PATH = '/owner';
/** How long an enrollment link works. */
export const ENROLL_MS = 15 * 60 * 1000;
/** How long a passkey prompt may take. */
export const CHALLENGE_MS = 5 * 60 * 1000;
/** How long a session lasts. */
export const SESSION_MS = 60 * 60 * 1000;
export const SESSION_COOKIE = '__Host-bobo-owner';
/** Larger than any passkey response. */
const MAX_BODY_BYTES = 16 * 1024;
/**
 * The one owner route that takes a whole rule file, which is larger once
 * form-encoded. It has its own, larger limit; written out here because
 * owner-setup imports this module.
 */
const RULE_PASTE_PATH = `${OWNER_PATH}/setup/rules`;
/** Room for a bot's request to connect, which comes back here after sign-in. */
const MAX_NEXT_LENGTH = 4096;
/** The passkey's user handle. The hub has one owner, so it is the same for every passkey. */
const USER_ID = new Uint8Array(new TextEncoder().encode(`${PRODUCT_NAME}-owner`));

const KEY = {
  passkey: (id: string) => `owner:passkey:${id}`,
  passkeys: 'owner:passkey:',
  enroll: (hash: string) => `owner:enroll:${hash}`,
  challenge: (challenge: string) => `owner:challenge:${challenge}`,
  session: (hash: string) => `owner:session:${hash}`,
};

/** What is kept of a passkey: never anything that could sign in by itself. */
interface Passkey {
  id: string;
  /** The COSE public key, base64url. */
  public_key: string;
  counter: number;
  transports: string[];
  added_at: string;
}

type Challenge = { kind: 'enroll'; enroll: string } | { kind: 'sign-in' };

const B64URL = /^[A-Za-z0-9_-]{1,1024}$/;

const toB64url = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromB64url = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** A new random token and the hash it is kept under. */
async function newToken(): Promise<{ token: string; hash: string }> {
  const token = generateKey();
  return { token, hash: await sha256Hex(token) };
}

/**
 * Makes a one-time link that adds a passkey. The path is returned once; only
 * its hash is kept.
 */
export async function newEnrollLink(
  store: Store,
  now: Date,
): Promise<{ path: string; expires_at: string }> {
  const { token, hash } = await newToken();
  const until = now.getTime() + ENROLL_MS;
  const expiresAt = new Date(until).toISOString();
  await store.kvPut(KEY.enroll(hash), expiresAt, until);
  return { path: `${OWNER_PATH}/enroll/${token}`, expires_at: expiresAt };
}

/** Whether the owner has added a passkey yet. */
export async function hasPasskey(store: Store, now: Date): Promise<boolean> {
  return (await store.kvList(KEY.passkeys, now.getTime(), { limit: 1 })).length > 0;
}

/** The owner's passkeys, oldest key first. */
async function passkeys(store: Store, now: number): Promise<Passkey[]> {
  const entries = await store.kvList(KEY.passkeys, now, { limit: 100 });
  return entries.map((entry) => JSON.parse(entry.value) as Passkey);
}

const cookieOf = (header: string | undefined): string | undefined => {
  for (const part of (header ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === SESSION_COOKIE) return value.join('=');
  }
  return undefined;
};

/** Whether the request comes from the owner, signed in. */
export async function isOwner(store: Store, request: Request, now: Date): Promise<boolean> {
  const token = cookieOf(request.headers.get('cookie') ?? undefined);
  if (token === undefined || token.length > 256) return false;
  return (await store.kvGet(KEY.session(await sha256Hex(token)), now.getTime())) !== undefined;
}

/** A path on this hub to go to after signing in. Anything else is the owner page. */
export function safeNext(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_NEXT_LENGTH) return OWNER_PATH;
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return OWNER_PATH;
  // No control characters: a header or a log line could be cut by one.
  for (let at = 0; at < value.length; at += 1) {
    const code = value.charCodeAt(at);
    if (code < 0x20 || code === 0x7f) return OWNER_PATH;
  }
  return value;
}

/** The challenge a passkey response answers, read from its client data. The library checks the rest. */
function challengeOf(response: { response?: { clientDataJSON?: unknown } }): string | undefined {
  try {
    const data = response.response?.clientDataJSON;
    if (typeof data !== 'string' || !B64URL.test(data)) return undefined;
    const parsed: unknown = JSON.parse(new TextDecoder().decode(fromB64url(data)));
    const challenge = (parsed as { challenge?: unknown }).challenge;
    return typeof challenge === 'string' && B64URL.test(challenge) ? challenge : undefined;
  } catch {
    return undefined;
  }
}

export interface OwnerDeps {
  store: Store;
  now: () => Date;
  /** Limits how often anyone may ask for a sign-in prompt. The defaults in rate.ts if absent. */
  rateLimits?: RateLimits;
  /** The address a request came from, if the platform says. See `HubOptions.clientAddress`. */
  clientAddress?: (request: Request) => string | undefined;
}

/** Said when too many sign-in prompts were asked for. */
const TOO_MANY = 'Too many tries. Wait a few minutes, then try again.';

/** Said for every failure, whatever it was, so that a failure tells an attacker nothing. */
const FAILED = 'That did not work. Try again, or ask your hub for a new link.';

export function ownerRoutes(deps: OwnerDeps): Hono {
  const { store } = deps;
  const app = new Hono();

  const html = (c: Context, body: string, status: 200 | 404 = 200) =>
    c.body(body, status, { ...OWNER_PAGE_HEADERS, 'content-type': 'text/html; charset=utf-8' });
  const json = (c: Context, body: unknown, status: 200 | 400 | 403 = 200) =>
    c.body(JSON.stringify(body), status, {
      'cache-control': 'no-store',
      'content-type': 'application/json',
      'x-content-type-options': 'nosniff',
    });
  const failed = (c: Context) => json(c, { ok: false, error: FAILED }, 400);
  const where = (c: Context) => {
    const url = new URL(c.req.url);
    return { origin: url.origin, rpID: url.hostname };
  };
  const enrollHash = (c: Context) => sha256Hex(c.req.param('token') ?? '');
  /** Until when an enrollment link works, or nothing for a link that does not. */
  const enrollUntil = (hash: string) => store.kvGet(KEY.enroll(hash), deps.now().getTime());

  /** A session for the owner, as a cookie. */
  const startSession = async (c: Context, passkey: string): Promise<void> => {
    const { token, hash } = await newToken();
    const now = deps.now();
    await store.kvPut(
      KEY.session(hash),
      JSON.stringify({ passkey, at: now.toISOString() }),
      now.getTime() + SESSION_MS,
    );
    c.header(
      'set-cookie',
      `${SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${String(SESSION_MS / 1000)}`,
    );
  };

  /** Reads a JSON body posted by a page of this hub, or nothing. */
  const posted = async (c: Context): Promise<Record<string, unknown> | undefined> => {
    if (c.req.header('origin') !== where(c).origin) return undefined;
    if (!(c.req.header('content-type') ?? '').startsWith('application/json')) return undefined;
    try {
      const body: unknown = await c.req.json();
      return typeof body === 'object' && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  };

  const issueChallenge = async (challenge: string, claim: Challenge): Promise<void> => {
    await store.kvPut(
      KEY.challenge(challenge),
      JSON.stringify(claim),
      deps.now().getTime() + CHALLENGE_MS,
    );
  };

  /** Takes the challenge a response answers, once. */
  const takeChallenge = async (credential: unknown): Promise<{ challenge: string; claim: Challenge } | undefined> => {
    if (typeof credential !== 'object' || credential === null) return undefined;
    const challenge = challengeOf(credential);
    if (challenge === undefined) return undefined;
    const kept = await store.kvTake(KEY.challenge(challenge), deps.now().getTime());
    return kept === undefined ? undefined : { challenge, claim: JSON.parse(kept) as Challenge };
  };

  app.use(`${OWNER_PATH}/*`, except(RULE_PASTE_PATH, bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => failed(c) })));

  app.get(OWNER_PATH, async (c) => {
    const now = deps.now();
    if (!(await isOwner(store, c.req.raw, now))) return c.redirect(`${OWNER_PATH}/sign-in`, 303);
    return c.body(signedInPage((await passkeys(store, now.getTime())).length), 200, FORM_PAGE_HEADERS);
  });

  // Adding a passkey.

  app.get(`${OWNER_PATH}/enroll/:token`, async (c) => {
    const until = await enrollUntil(await enrollHash(c));
    if (until === undefined) return html(c, deadLinkPage(), 404);
    const path = `${OWNER_PATH}/enroll/${c.req.param('token')}`;
    return html(c, enrollPage({ options: `${path}/options`, submit: path }, until, deps.now()));
  });

  app.post(`${OWNER_PATH}/enroll/:token/options`, async (c) => {
    if ((await posted(c)) === undefined) return failed(c);
    const hash = await enrollHash(c);
    if ((await enrollUntil(hash)) === undefined) return failed(c);
    const { rpID } = where(c);
    const known = await passkeys(store, deps.now().getTime());
    const options = await generateRegistrationOptions({
      rpName: PRODUCT_NAME,
      rpID,
      userID: USER_ID,
      userName: `${PRODUCT_NAME} owner`,
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: known.map((passkey) => ({ id: passkey.id, transports: passkey.transports })),
    });
    await issueChallenge(options.challenge, { kind: 'enroll', enroll: hash });
    return json(c, { ok: true, options });
  });

  app.post(`${OWNER_PATH}/enroll/:token`, async (c) => {
    try {
      const body = await posted(c);
      if (body === undefined) return failed(c);
      const hash = await enrollHash(c);
      const taken = await takeChallenge(body['credential']);
      if (taken?.claim.kind !== 'enroll' || taken.claim.enroll !== hash) return failed(c);
      const { origin, rpID } = where(c);
      const result = await verifyRegistrationResponse({
        response: body['credential'] as RegistrationResponseJSON,
        expectedChallenge: taken.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
      if (!result.verified) return failed(c);
      // The link works once: of two that arrive together, one adds a passkey.
      if ((await store.kvTake(KEY.enroll(hash), deps.now().getTime())) === undefined) return failed(c);
      const { credential } = result.registrationInfo;
      if (!B64URL.test(credential.id)) return failed(c);
      const passkey: Passkey = {
        id: credential.id,
        public_key: toB64url(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports ?? [],
        added_at: deps.now().toISOString(),
      };
      await store.kvPut(KEY.passkey(passkey.id), JSON.stringify(passkey));
      await startSession(c, passkey.id);
      return json(c, { ok: true, next: OWNER_PATH });
    } catch {
      return failed(c);
    }
  });

  // Signing in.

  app.get(`${OWNER_PATH}/sign-in`, async (c) => {
    const next = safeNext(c.req.query('next'));
    if (await isOwner(store, c.req.raw, deps.now())) return c.redirect(next, 303);
    const path = `${OWNER_PATH}/sign-in`;
    return html(c, signInPage({ options: `${path}/options`, submit: path }, next));
  });

  app.post(`${OWNER_PATH}/sign-in/options`, async (c) => {
    if ((await posted(c)) === undefined) return failed(c);
    // Anyone can ask for a prompt, and each one is kept for a few minutes,
    // so how often is limited, for the address and for the hub.
    const at = deps.now().getTime();
    const taken = await takeOpen(
      store,
      deps.rateLimits ?? DEFAULT_RATE_LIMITS,
      at,
      deps.clientAddress?.(c.req.raw),
    );
    if (!taken.ok) return tooMany(taken, at, { ok: false, error: TOO_MANY });
    // Passkeys the device finds by itself: the hub names none, so the page
    // says nothing about which passkeys exist.
    const options = await generateAuthenticationOptions({
      rpID: where(c).rpID,
      userVerification: 'required',
    });
    await issueChallenge(options.challenge, { kind: 'sign-in' });
    return json(c, { ok: true, options });
  });

  app.post(`${OWNER_PATH}/sign-in`, async (c) => {
    try {
      const body = await posted(c);
      if (body === undefined) return failed(c);
      const taken = await takeChallenge(body['credential']);
      if (taken?.claim.kind !== 'sign-in') return failed(c);
      const response = body['credential'] as AuthenticationResponseJSON;
      if (typeof response.id !== 'string' || !B64URL.test(response.id)) return failed(c);
      const kept = await store.kvGet(KEY.passkey(response.id), deps.now().getTime());
      if (kept === undefined) return failed(c);
      const passkey = JSON.parse(kept) as Passkey;
      const { origin, rpID } = where(c);
      const result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: taken.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        credential: {
          id: passkey.id,
          publicKey: fromB64url(passkey.public_key),
          counter: passkey.counter,
          transports: passkey.transports,
        },
        requireUserVerification: true,
      });
      if (!result.verified) return failed(c);
      await store.kvPut(
        KEY.passkey(passkey.id),
        JSON.stringify({ ...passkey, counter: result.authenticationInfo.newCounter }),
      );
      await startSession(c, passkey.id);
      return json(c, { ok: true, next: safeNext(body['next']) });
    } catch {
      return failed(c);
    }
  });

  app.post(`${OWNER_PATH}/sign-out`, async (c) => {
    // Like every other owner POST, only the hub's own page may send it: a
    // page elsewhere must not be able to sign the owner out.
    if (c.req.header('origin') !== where(c).origin) return failed(c);
    const token = cookieOf(c.req.header('cookie'));
    if (token !== undefined && token.length <= 256) {
      await store.kvDelete(KEY.session(await sha256Hex(token)));
    }
    c.header('set-cookie', `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
    return c.redirect(`${OWNER_PATH}/sign-in`, 303);
  });

  return app;
}
