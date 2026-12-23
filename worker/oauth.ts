// OAuth sign-in for bots, on Workers. Most bots that live in a phone app
// connect to an MCP server by signing in with OAuth; this is what lets them.
//
// The authorization server is `@cloudflare/workers-oauth-provider`, not code
// of the hub's. It stands in front of every request:
//
//   /mcp                                  -> needs a token it issued, or a
//                                            bot's static key; then the hub
//   /.well-known/oauth-protected-resource -> where a bot learns how to sign in
//   /.well-known/oauth-authorization-server
//   /oauth/register                       -> a bot's app registers itself
//   /oauth/token                          -> codes and refresh tokens become tokens
//   /authorize                            -> the owner's page: src/hub/connect.ts
//   anything else                         -> the hub, as before
//
// Registering an app and opening the connect page are open to anyone, and
// make the hub keep a record or fetch an address. Both are counted, for the
// address they came from and for the hub, before the library sees them.
//
// The library keeps its records in the hub's own store, through a view that
// looks like Workers KV (src/hub/oauth-store.ts). Static keys pass the same
// gate through its `resolveExternalToken` hook, so every credential becomes a
// bot in one place.

import {
  AuthorizationError,
  CimdFetchError,
  ExternalTokenError,
  getOAuthApi,
  OAuthProvider,
  type OAuthHelpers,
  type OAuthProviderOptions,
} from '@cloudflare/workers-oauth-provider';

import type { BotId } from '../src/policy';
import {
  AUTHORIZE_PATH,
  connectRoutes,
  identify,
  OAUTH_SCOPE,
  oauthKv,
  DEFAULT_RATE_LIMITS,
  NO_KEY_IN_USE,
  PRODUCT_NAME,
  registeredCaller,
  takeOpen,
  tooMany,
  type ConnectBindings,
  type GrantProps,
  type Hub,
  type RateLimits,
} from '../src/hub';
import type { Store } from '../src/store';

/** How long an access token works: an hour. */
export const ACCESS_TOKEN_SECONDS = 60 * 60;
/**
 * How long a connection lasts without use: 30 days. Each refresh starts the
 * 30 days again, so a bot in use stays connected, and the owner can end a
 * connection at any time with the disconnect route.
 */
export const IDLE_SECONDS = 30 * 24 * 60 * 60;
export const TOKEN_PATH = '/oauth/token';
export const REGISTER_PATH = '/oauth/register';
export const MCP_PATH = '/mcp';

interface OAuthEnv {
  OAUTH_KV: KVNamespace;
  /** Set by the library on the env it hands to the pages. */
  OAUTH_PROVIDER?: OAuthHelpers;
}

export interface OAuthDeps {
  store: Store;
  hub: Hub;
  /** The owner's rule file, as the hub reads it. */
  loadRules: () => unknown;
  /** Every request the library does not answer itself and that is not the owner's connect page. */
  rest: (request: Request) => Response | Promise<Response>;
  waitUntil: (work: Promise<unknown>) => void;
  now?: () => Date;
  /** The defaults in src/hub/rate.ts if absent. */
  rateLimits?: RateLimits;
  /** The address a request came from. See `HubOptions.clientAddress`. */
  clientAddress?: (request: Request) => string | undefined;
}

export interface OAuthHub {
  fetch(request: Request): Promise<Response>;
  /** Ends every OAuth connection of a bot, and says how many there were. */
  disconnect(bot: BotId, origin: string): Promise<number>;
}

/** The library's errors that it throws on purpose, and where the browser may go back to. */
function expected(error: unknown): { redirectTo?: string } | undefined {
  if (error instanceof AuthorizationError) {
    return error.redirectTo === undefined ? {} : { redirectTo: error.redirectTo };
  }
  if (error instanceof CimdFetchError) return {};
  return undefined;
}

export function oauthHub(deps: OAuthDeps): OAuthHub {
  const { store, hub } = deps;
  const now = deps.now ?? (() => new Date());
  const kv = oauthKv(store, now) as unknown as KVNamespace;
  // A new env for every request: the library keeps its helpers on it, made
  // for the address the request came to.
  const envFor = (): OAuthEnv => ({ OAUTH_KV: kv });
  const connect = connectRoutes({ store, now, loadRules: deps.loadRules, expected });

  /** A refusal for a token that stands for no bot any more. */
  const gone = (origin: string): Response =>
    Response.json(
      { error: 'invalid_token' },
      {
        status: 401,
        headers: {
          'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${MCP_PATH}"`,
        },
      },
    );

  const options = (origin: string): OAuthProviderOptions<OAuthEnv> => {
    const resource = origin + MCP_PATH;
    return {
      apiRoute: MCP_PATH,
      apiHandler: {
        // Called only with a token the library checked. Its props say which
        // bot it stands for; the bot must still be registered.
        async fetch(request, _env, ctx) {
          const props = (ctx as unknown as { props?: Partial<GrantProps> }).props;
          const caller = await registeredCaller(store, props?.bot);
          return caller === undefined ? gone(origin) : hub.serveMcp(request, caller);
        },
      },
      defaultHandler: {
        async fetch(request, handlerEnv) {
          const { pathname } = new URL(request.url);
          const oauth = handlerEnv.OAUTH_PROVIDER;
          if (pathname === AUTHORIZE_PATH && oauth !== undefined) {
            const bindings: ConnectBindings<unknown> = { oauth };
            return connect.fetch(request, bindings);
          }
          return deps.rest(request);
        },
      },
      authorizeEndpoint: AUTHORIZE_PATH,
      tokenEndpoint: TOKEN_PATH,
      clientRegistrationEndpoint: REGISTER_PATH,
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: [OAUTH_SCOPE],
      requiredScopes: [OAUTH_SCOPE],
      resourceMetadata: { resource, authorization_servers: [origin], resource_name: PRODUCT_NAME },
      accessTokenTTL: ACCESS_TOKEN_SECONDS,
      refreshTokenTTL: IDLE_SECONDS,
      refreshTokenIdleTTL: IDLE_SECONDS,
      // A bearer credential the library did not issue: a bot's static key.
      resolveExternalToken: async ({ token }) => {
        const caller = await identify(store, token);
        // The library answers with this text and its own challenge, so an app
        // still finds where to sign in.
        if (caller === undefined) {
          throw new ExternalTokenError('invalid_token', { statusCode: 401, description: NO_KEY_IN_USE });
        }
        const props: GrantProps = { bot: caller.id };
        return { props, audience: resource };
      },
    };
  };

  // The issuer and the resource are this hub's own address, read from the
  // request. On Workers that is safe: Cloudflare sends a request to this
  // Worker only for a host name it serves.
  let built: { origin: string; options: OAuthProviderOptions<OAuthEnv>; provider: OAuthProvider<OAuthEnv> } | undefined;
  const providerFor = (origin: string) => {
    if (built?.origin !== origin) {
      const made = options(origin);
      built = { origin, options: made, provider: new OAuthProvider<OAuthEnv>(made) };
    }
    return built;
  };

  const context = {
    waitUntil: (work: Promise<unknown>) => {
      deps.waitUntil(work);
    },
    passThroughOnException: () => undefined,
    props: undefined,
  } as unknown as ExecutionContext;

  /** Whether a request is one that anyone may make and that is counted. */
  const counted = (request: Request, pathname: string): boolean =>
    (pathname === REGISTER_PATH && request.method === 'POST') ||
    (pathname === AUTHORIZE_PATH && request.method === 'GET');

  return {
    async fetch(request) {
      const url = new URL(request.url);
      if (counted(request, url.pathname)) {
        const at = now().getTime();
        const taken = await takeOpen(
          store,
          deps.rateLimits ?? DEFAULT_RATE_LIMITS,
          at,
          deps.clientAddress?.(request),
        );
        if (!taken.ok) {
          return tooMany(taken, at, {
            error: 'temporarily_unavailable',
            error_description: 'Too many requests. Try again later.',
          });
        }
      }
      return providerFor(url.origin).provider.fetch(request, envFor(), context);
    },

    async disconnect(bot, origin) {
      const helpers = getOAuthApi(providerFor(origin).options, envFor());
      let ended = 0;
      let cursor: string | undefined;
      do {
        const page = await helpers.listUserGrants(bot, cursor === undefined ? {} : { cursor });
        for (const grant of page.items) {
          await helpers.revokeGrant(grant.id, bot);
          ended += 1;
        }
        cursor = page.cursor;
      } while (cursor !== undefined);
      return ended;
    },
  };
}
