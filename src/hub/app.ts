// The HTTP surface, written against web-standard Request and Response so the
// same app runs on Cloudflare Workers and on Node.
//
// Routes, and nothing else:
//   GET  /                  -> a health line
//   ANY  /mcp               -> the MCP endpoint, for a request that carries a registered key
//                              (on Workers the OAuth library checks it first: worker/oauth.ts)
//   GET  /approvals/<link>  -> shows the owner the held message a link is for
//   POST /approvals/<link>  -> takes the owner's answer to it
// A request is identified before the MCP SDK sees a byte of it.
//
// The body limit must leave room for the largest message text once it is
// written as JSON, where one byte can take six.

import { createMcpHandler } from '@modelcontextprotocol/server';
import { Hono } from 'hono';

import { evaluate as policyEvaluate, type BotId } from '../policy';
import type { Store } from '../store';
import {
  approvalLinks,
  APPROVALS_PATH,
  DEFAULT_HOLD_MS,
  DEFAULT_LINK_MS,
  isWaiting,
  linkPair,
  showApproval,
  takeAnswer,
  type ApprovalDeps,
  type LinkPair,
} from './approvals';
import { PRODUCT_NAME } from './brand';
import type { Evaluate } from './decide';
import { doorbellKeeper } from './doorbell-keep';
import { deliveryRinger, doorbellRinger, type Doorbell } from './doorbell';
import { bearerKey, identify, NO_KEY_IN_USE, type Caller } from './keys';
import { namesInUse } from './names';
import { buildMcpServer, type McpDeps } from './mcp';
import { ownerRulesRoutes } from './owner-rules';
import { ownerSetupRoutes } from './owner-setup';
import { ownerLogRoutes } from './owner-log';
import { countInBar, ownerWaitingRoutes } from './owner-waiting';
import { maySuggest, type ProposalNotice } from './proposals';
import type { TelegramDeps } from './telegram';
import { OWNER_PATH, ownerRoutes } from './owner';
import { DEFAULT_MAX_TEXT_BYTES } from './pipeline';
import { DEFAULT_RATE_LIMITS, type RateLimits } from './rate';
import { wasHandedOver } from './waiting';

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
  /**
   * The secret that signs approval links, 32 characters or more. Without
   * one, or with a shorter one, no link is issued and none is accepted: a
   * held message stays held until it expires, or until the owner stops all
   * that waits from its bot.
   */
  approvalSecret?: string | undefined;
  /** How long a held message waits for the owner, in milliseconds. A day if absent. */
  holdMs?: number;
  /** How long an approval link can be used, in milliseconds. 15 minutes if absent. */
  linkMs?: number;
  /**
   * Told when a message was held, with the links that answer it. Not called
   * when the hub has no approval secret. It gets names and links, never the
   * message text.
   */
  onHeld?: (notice: HeldNotice) => void | Promise<void>;
  /**
   * The doorbell of each bot that has one. When a message is delivered to
   * such a bot, by the pipeline or by the owner's approval, the hub rings it.
   * See `src/hub/doorbell.ts`.
   */
  doorbells?: ReadonlyMap<BotId, Doorbell>;
  /** Keeps the runtime alive for a ring that ends after the response, as a Worker's `waitUntil` does. */
  waitUntil?: (work: Promise<unknown>) => void;
  /** Sends the rings. Only tests pass one. */
  doorbellFetch?: typeof fetch;
  /** How often a bot may send, and how often anyone may ask for a passkey prompt. The defaults in rate.ts if absent. */
  rateLimits?: RateLimits;
  /**
   * The address a request came from, as the platform reports it, or nothing
   * when it cannot tell. Used only to count requests made before signing in.
   * Without it, those are counted for the hub as a whole.
   */
  clientAddress?: (request: Request) => string | undefined;
  /**
   * The rule file in use, as the owner wrote it. A bot that may suggest rules
   * reads it with `get_rules`. Without it, that tool gives only the sentences.
   */
  readRulesText?: () => string | undefined | Promise<string | undefined>;
  /**
   * Writes the rule file. With it, the owner can put rules a bot suggested
   * in use from the page at `/owner/rules`. Without it, they can only reject them there.
   */
  writeRules?: (text: string) => void | Promise<void>;
  /** Told when a bot suggested new rules. It gets names and counts, never the file or the bot's note. */
  onProposal?: (notice: ProposalNotice) => void | Promise<void>;
  /** The hub's Telegram bot, for pairing the owner's chat from the setup page. See telegram.ts. */
  telegram?: TelegramDeps;
}

/** What `onHeld` is told about a held message. */
export interface HeldNotice extends LinkPair {
  id: string;
  kind: 'message' | 'reply';
  from: string;
  to: string;
  /** What the owner calls the two bots, if they have names. */
  from_name?: string;
  to_name?: string;
  topic: string;
  /** ISO 8601. When the message stops waiting. */
  expires_at: string;
}

export const DEFAULT_MAX_BODY_BYTES = 128 * 1024;

const refusal = (status: 401 | 403 | 404 | 500, error: string, headers?: HeadersInit): Response =>
  Response.json({ error }, { status, ...(headers === undefined ? {} : { headers }) });

/** Carries the identified caller from the route to the server factory, through the SDK. */
const CALLER = 'caller';
/** Whether the caller gets the rules helper's tools: see `maySuggest`. */
const RULES_HELPER = 'rules_helper';

/**
 * The hub's routes, and `serveMcp`: the MCP endpoint for a caller that
 * something in front of the hub has identified already, as the OAuth library
 * does on Workers. Whoever calls it vouches for the caller.
 */
export type Hub = Hono & {
  serveMcp(request: Request, caller: Caller): Promise<Response>;
};

export function createHub(options: HubOptions): Hub {
  const now = options.now ?? (() => new Date());
  const links = approvalLinks(options.approvalSecret);
  const linkMs = options.linkMs ?? DEFAULT_LINK_MS;
  const { onHeld } = options;
  const rateLimits = options.rateLimits ?? DEFAULT_RATE_LIMITS;
  const fromComputer = options.doorbells ?? new Map<BotId, Doorbell>();
  // Doorbells the owner sets on the setup page are sealed under the approval secret. See doorbell-keep.ts.
  const keeper = doorbellKeeper(options.store, options.approvalSecret, now);
  /** What the owner calls each bot, from the rule file in use at that moment. */
  const names = () => namesInUse(options.loadRules);
  const ring =
    fromComputer.size === 0 && keeper === undefined
      ? undefined
      : doorbellRinger({
          doorbells: fromComputer,
          ...(keeper === undefined ? {} : { kept: (bot: BotId) => keeper.ring(bot) }),
          now,
          nameOf: async (bot) => (await names()).get(bot),
          ...(options.doorbellFetch === undefined ? {} : { fetch: options.doorbellFetch }),
          ...(options.waitUntil === undefined ? {} : { waitUntil: options.waitUntil }),
        });
  const onDelivered =
    ring === undefined
      ? undefined
      : deliveryRinger({
          ring,
          hasReply: (id) => wasHandedOver(options.store, id),
          ...(options.waitUntil === undefined ? {} : { waitUntil: options.waitUntil }),
        });

  const deps: McpDeps = {
    store: options.store,
    loadRules: options.loadRules,
    evaluate: options.evaluate ?? policyEvaluate,
    now,
    newId: () => crypto.randomUUID(),
    maxTextBytes: options.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES,
    holdMs: options.holdMs ?? DEFAULT_HOLD_MS,
    rateLimits,
    ...(options.readRulesText === undefined ? {} : { readRulesText: options.readRulesText }),
    ...(options.onProposal === undefined ? {} : { onProposal: options.onProposal }),
    ...(onDelivered === undefined ? {} : { onDelivered }),
    ...(links === undefined || onHeld === undefined
      ? {}
      : {
          onHeld: async (message) => {
            const at = now().getTime();
            if (!isWaiting(message, at)) return;
            const known = await names();
            const [fromName, toName] = [known.get(message.from), known.get(message.to)];
            await onHeld({
              id: message.id,
              kind: message.kind,
              from: message.from,
              to: message.to,
              ...(fromName === undefined ? {} : { from_name: fromName }),
              ...(toName === undefined ? {} : { to_name: toName }),
              topic: message.topic,
              expires_at: message.held.expires_at,
              ...(await linkPair(links, message, at, linkMs)),
            });
          },
        }),
  };
  const approvals: ApprovalDeps = {
    store: options.store,
    now,
    links,
    ...(onDelivered === undefined ? {} : { onDelivered }),
  };
  const allowedOrigins = new Set(options.allowedOrigins ?? []);

  // Stateless: the SDK builds a fresh server for each request and keeps
  // nothing between requests. No caller means no server: the route below
  // never lets such a request through, and this refuses it again if it did.
  const mcp = createMcpHandler(
    (context) => {
      const caller = context.authInfo?.extra?.[CALLER] as Caller | undefined;
      if (caller === undefined) throw new Error('mcp: request was not identified');
      return buildMcpServer(deps, caller, { rulesHelper: context.authInfo?.extra?.[RULES_HELPER] === true });
    },
    { maxRequestBodySize: options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES },
  );

  /** The MCP endpoint, for a caller already identified. No credential goes past here. */
  const serveMcp = async (request: Request, caller: Caller): Promise<Response> => {
    const origin = request.headers.get('origin');
    if (origin !== null && !allowedOrigins.has(origin)) return refusal(403, 'forbidden');
    // The rules helper's tools are offered only to a bot that strangers'
    // words cannot reach, under the rules in use now. The tools check again
    // when they are called. An error here offers nothing.
    const rulesHelper = await maySuggest(deps, caller).catch(() => false);
    return mcp.fetch(request, {
      authInfo: { token: '', clientId: caller.id, scopes: [], extra: { [CALLER]: caller, [RULES_HELPER]: rulesHelper } },
    });
  };

  const app = new Hono();

  app.get('/', (c) => c.text(`${PRODUCT_NAME} ok`));

  // A bot's static key. On Workers the OAuth library stands in front of
  // /mcp, checks keys and tokens alike, and calls `serveMcp`: this route is
  // then never reached.
  app.all('/mcp', async (c) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !allowedOrigins.has(origin)) return refusal(403, 'forbidden');

    const caller = await identify(options.store, bearerKey(c.req.header('authorization')));
    if (caller === undefined) {
      return Response.json(
        { error: 'unauthorized', error_description: NO_KEY_IN_USE },
        { status: 401, headers: { 'www-authenticate': 'Bearer' } },
      );
    }
    // The key itself goes no further than this function.
    return serveMcp(c.req.raw, caller);
  });

  // The link is the owner's credential here: a request needs no key, and a
  // bot's key opens nothing. GET only shows. POST is the one thing that answers.
  app.get(`${APPROVALS_PATH}/:link`, (c) => showApproval(approvals, c.req.param('link')));
  app.post(`${APPROVALS_PATH}/:link`, (c) => takeAnswer(approvals, c.req.param('link')));

  // How many messages wait, in the bar of every page of the signed-in owner.
  app.use(`${OWNER_PATH}/*`, async (c, next) => {
    await next();
    const answer = c.res;
    const counted = await countInBar({ store: options.store, now }, c.req.raw, answer);
    if (counted !== answer) c.res = counted;
  });

  // The owner's passkey and session. See owner.ts.
  app.route(
    '/',
    ownerRoutes({
      store: options.store,
      now,
      rateLimits,
      ...(options.clientAddress === undefined ? {} : { clientAddress: options.clientAddress }),
    }),
  );

  // What waits for the owner, at `/owner`. See owner-waiting.ts.
  app.route('/', ownerWaitingRoutes({ store: options.store, now, links, linkMs, names }));

  // Rules a bot suggested, answered by the owner. See owner-rules.ts.
  app.route(
    '/',
    ownerRulesRoutes({
      store: options.store,
      now,
      loadRules: options.loadRules,
      evaluate: deps.evaluate,
      ...(options.readRulesText === undefined ? {} : { readRulesText: options.readRulesText }),
      ...(options.writeRules === undefined ? {} : { writeRules: options.writeRules }),
    }),
  );

  // The owner's setup page: keys and the rule file, from a phone. See owner-setup.ts.
  app.route(
    '/',
    ownerSetupRoutes({
      store: options.store,
      now,
      ...(options.readRulesText === undefined ? {} : { readRulesText: options.readRulesText }),
      ...(options.writeRules === undefined ? {} : { writeRules: options.writeRules }),
      ...(options.telegram === undefined ? {} : { telegram: options.telegram }),
      doorbells: { fromComputer: new Set(fromComputer.keys()), ...(keeper === undefined ? {} : { keeper }) },
    }),
  );

  // What happened, for the owner's phone. See owner-log.ts.
  app.route('/', ownerLogRoutes({ store: options.store, now, names }));

  app.notFound(() => refusal(404, 'not found'));
  // An unexpected error says nothing about itself to the caller.
  app.onError(() => refusal(500, 'internal error'));

  return Object.assign(app, { serveMcp });
}
