// The HTTP surface, written against web-standard Request and Response so the
// same app runs on Cloudflare Workers and on Node.
//
// Routes, and nothing else:
//   GET /     -> a health line
//   ANY /mcp  -> the MCP endpoint, for a request that carries a registered key
// A request is identified before the MCP SDK sees a byte of it.
//
// The body limit must leave room for the largest message text once it is
// written as JSON, where one byte can take six.

import { createMcpHandler } from '@modelcontextprotocol/server';
import { Hono } from 'hono';

import { evaluate as policyEvaluate } from '../policy';
import type { Store } from '../store';
import { PRODUCT_NAME } from './brand';
import type { Evaluate } from './decide';
import { bearerKey, identify, type Caller } from './keys';
import { buildMcpServer, type McpDeps } from './mcp';
import { DEFAULT_MAX_TEXT_BYTES } from './pipeline';

export interface HubOptions {
  store: Store;
  /**
   * Returns the owner's rule file, parsed but not checked. Called every time
   * the rules are needed, so a changed file takes effect at once. May return
   * a promise. If it throws, nothing is allowed.
   */
  loadRules: () => unknown;
  /**
   * The policy. Only tests pass one, to show what the hub does with each kind
   * of decision, including a broken one. Everything else gets the real `evaluate`.
   */
  evaluate?: Evaluate;
  /**
   * Web origins that may call the MCP endpoint from a browser. Empty by
   * default: bots are not browsers, so a request that carries an `Origin`
   * header is refused unless its origin is listed here.
   */
  allowedOrigins?: readonly string[];
  /** The largest request body the MCP endpoint reads, in bytes. */
  maxBodyBytes?: number;
  /** The largest message text, in UTF-8 bytes. A longer one is blocked and logged. */
  maxTextBytes?: number;
  /** The clock. Only tests pass one. */
  now?: () => Date;
}

export const DEFAULT_MAX_BODY_BYTES = 128 * 1024;

const refusal = (status: 401 | 403 | 404 | 500, error: string, headers?: HeadersInit): Response =>
  Response.json({ error }, { status, ...(headers === undefined ? {} : { headers }) });

/** Carries the identified caller from the route to the server factory, through the SDK. */
const CALLER = 'caller';

export function createHub(options: HubOptions): Hono {
  const deps: McpDeps = {
    store: options.store,
    loadRules: options.loadRules,
    evaluate: options.evaluate ?? policyEvaluate,
    now: options.now ?? (() => new Date()),
    newId: () => crypto.randomUUID(),
    maxTextBytes: options.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES,
  };
  const allowedOrigins = new Set(options.allowedOrigins ?? []);

  // Stateless: the SDK builds a fresh server for each request and keeps
  // nothing between requests. No caller means no server: the route below
  // never lets such a request through, and this refuses it again if it did.
  const mcp = createMcpHandler(
    (context) => {
      const caller = context.authInfo?.extra?.[CALLER] as Caller | undefined;
      if (caller === undefined) throw new Error('mcp: request was not identified');
      return buildMcpServer(deps, caller);
    },
    { maxRequestBodySize: options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES },
  );

  const app = new Hono();

  app.get('/', (c) => c.text(`${PRODUCT_NAME} ok`));

  app.all('/mcp', async (c) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !allowedOrigins.has(origin)) return refusal(403, 'forbidden');

    const caller = await identify(options.store, bearerKey(c.req.header('authorization')));
    if (caller === undefined) {
      return refusal(401, 'unauthorized', { 'www-authenticate': 'Bearer' });
    }
    // The key itself goes no further than this function.
    return mcp.fetch(c.req.raw, {
      authInfo: { token: '', clientId: caller.id, scopes: [], extra: { [CALLER]: caller } },
    });
  });

  app.notFound(() => refusal(404, 'not found'));
  // An unexpected error says nothing about itself to the caller.
  app.onError(() => refusal(500, 'internal error'));

  return app;
}
