// Connecting a bot that signs in with OAuth, as most bots in phone apps do.
//
//   GET  /authorize  -> the owner, signed in, sees which app asks and picks
//                       which bot it is. Not signed in: to sign-in, and back
//   POST /authorize  -> the owner's answer: connect it as that bot, or refuse
//
// The OAuth library does the protocol: it checks the request (the app, where
// it sends the owner back to, PKCE, the resource), ties the page to the
// browser that opened it, and issues the code and the tokens. The hub does
// what only it can: it makes sure the owner is the one who answers, and it
// writes which bot the app is into the grant. From then on the app's tokens
// stand for that bot, and for nothing else.
//
// The library is Workers-only, so this file sees it through `ConnectOAuth`, a
// view of the few calls it makes. `worker/oauth.ts` passes the real one.

import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import type { BotId } from '../policy';
import type { Store } from '../store';
import { connectFailedPage, connectPage, connectPageHeaders, type ConnectFacts } from './connect-page';
import { registerBot } from './keys';
import { isBotId } from './names';
import { isOwner, OWNER_PATH } from './owner';
import { botsInRuleFile } from './registration';

export const AUTHORIZE_PATH = '/authorize';
/** The one scope. A token for it can use every tool; the rule file says what a bot may do. */
export const OAUTH_SCOPE = 'mcp';
/** Larger than any answer the page sends. */
const MAX_BODY_BYTES = 16 * 1024;

/** What a grant carries: which of the owner's bots the app is. */
export interface GrantProps {
  bot: BotId;
}

/**
 * The calls the hub makes to the OAuth library. `Asked` is the library's
 * checked authorization request; the hub never looks inside it.
 */
export interface ConnectOAuth<Asked> {
  parseAuthRequest(request: Request): Promise<Asked>;
  describeConsent(asked: Asked): Promise<ConnectFacts>;
  beginConsent(asked: Asked): Promise<{ handle: string; headers: Headers }>;
  approveConsent(
    request: Request,
    handle: string,
    options: { scope: string[] },
  ): Promise<{ request: Asked; headers: Headers }>;
  denyConsent(request: Request, handle: string): Promise<{ redirectTo: string; headers: Headers }>;
  completeAuthorization(options: {
    request: Asked;
    userId: string;
    metadata: GrantProps;
    scope: string[];
    props: GrantProps;
  }): Promise<{ redirectTo: string }>;
}

export interface ConnectDeps {
  store: Store;
  now: () => Date;
  /** The owner's rule file, as the hub reads it. Its `bots` are the bots an app can be. */
  loadRules: () => unknown;
  /**
   * For an error the library throws on purpose: where the browser may be
   * sent back to the app, when that is safe, or `{}` when it is not.
   * `undefined` for any other error.
   */
  expected: (error: unknown) => { redirectTo?: string } | undefined;
}

/** The library, for one request. */
export interface ConnectBindings<Asked> {
  oauth: ConnectOAuth<Asked>;
}

export function connectRoutes<Asked>(deps: ConnectDeps): Hono<{ Bindings: ConnectBindings<Asked> }> {
  const { store } = deps;
  const app = new Hono<{ Bindings: ConnectBindings<Asked> }>();

  /** The owner's bots, as the rule file lists them. None while there is no rule file that can be read. */
  const ownBots = async () => {
    try {
      return botsInRuleFile(await deps.loadRules()).sort((a, b) => (a.id < b.id ? -1 : 1));
    } catch {
      return [];
    }
  };

  const failed = (status: 400 | 403 | 500 = 400): Response =>
    new Response(connectFailedPage(), { status, headers: connectPageHeaders() });

  const redirect = (location: string, headers?: Headers): Response => {
    const out = new Headers(headers);
    out.set('location', location);
    out.set('cache-control', 'no-store');
    out.set('referrer-policy', 'no-referrer');
    return new Response(null, { status: 302, headers: out });
  };

  /** What went wrong, as the browser should see it. Only the library's own error redirects go back to the app. */
  const answerError = (error: unknown): Response => {
    const known = deps.expected(error);
    if (known === undefined) return failed(500);
    return known.redirectTo === undefined ? failed(400) : redirect(known.redirectTo);
  };

  app.use(AUTHORIZE_PATH, bodyLimit({ maxSize: MAX_BODY_BYTES, onError: () => failed() }));

  app.get(AUTHORIZE_PATH, async (c) => {
    try {
      const { oauth } = c.env;
      // The request is checked first, so a broken one goes nowhere near the sign-in.
      const asked = await oauth.parseAuthRequest(c.req.raw);
      if (!(await isOwner(store, c.req.raw, deps.now()))) {
        const url = new URL(c.req.url);
        return c.redirect(
          `${OWNER_PATH}/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`,
          303,
        );
      }
      const facts = await oauth.describeConsent(asked);
      const consent = await oauth.beginConsent(asked);
      const bots = (await ownBots()).map((bot) => bot.id);
      const headers = new Headers(consent.headers);
      for (const [name, value] of Object.entries(connectPageHeaders(facts.redirectUri))) {
        headers.set(name, value);
      }
      return new Response(
        connectPage(facts, { action: AUTHORIZE_PATH, handle: consent.handle }, bots),
        { status: 200, headers },
      );
    } catch (error) {
      return answerError(error);
    }
  });

  app.post(AUTHORIZE_PATH, async (c) => {
    try {
      const { oauth } = c.env;
      // Only a page of this hub may answer, and only the owner, signed in.
      if (c.req.header('origin') !== new URL(c.req.url).origin) return failed(403);
      if (!(c.req.header('content-type') ?? '').startsWith('application/x-www-form-urlencoded')) {
        return failed();
      }
      if (!(await isOwner(store, c.req.raw, deps.now()))) return failed(403);
      const form = await c.req.raw.clone().formData();
      const handle = form.get('handle');
      const decision = form.get('decision');
      if (typeof handle !== 'string' || handle === '' || handle.length > 512) return failed();

      if (decision === 'refuse') {
        const denied = await oauth.denyConsent(c.req.raw, handle);
        return redirect(denied.redirectTo, denied.headers);
      }
      if (decision !== 'connect') return failed();

      // The bot must be one the rule file lists now.
      const picked = form.get('bot');
      const listed = isBotId(picked) ? (await ownBots()).find((each) => each.id === picked) : undefined;
      if (listed === undefined) return failed();
      const bot = listed.id;

      const approved = await oauth.approveConsent(c.req.raw, handle, { scope: [OAUTH_SCOPE] });
      // A bot that signs in only with OAuth has no key yet. It is registered
      // with one that nobody is shown, so it has none that works; the owner
      // can still make it a key later.
      if ((await store.getBot(bot)) === undefined) await registerBot(store, listed);
      const props: GrantProps = { bot };
      // The bot is the grant's user. A second app for the same bot gets a
      // grant of its own; the same app connected again replaces its old one.
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: bot,
        metadata: props,
        scope: [OAUTH_SCOPE],
        props,
      });
      return redirect(redirectTo, approved.headers);
    } catch (error) {
      return answerError(error);
    }
  });

  return app;
}

