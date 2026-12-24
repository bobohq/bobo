// What waits for the owner: the first page after signing in.
//
//   GET  /owner               -> the messages that wait, the one with the
//                                least time left on top. Only reads. Not signed in: to sign-in
//   POST /owner/waiting/read  -> makes a link to one of them, as a notice
//                                carries, and leads to it. Changes nothing
//   POST /owner/waiting/stop  -> denies the messages of one bot that the page
//                                showed or counted, each with its own log entry
//   GET  /owner/waiting...    -> to /owner: what a phone may reload after a form
//
// Only the owner, signed in, and only from a page of this hub, as a form. The
// link is the usual one: signed, for one message, used once, for 15 minutes.
// Nothing is allowed here: that takes the approval page, which shows the text.

import { Hono, type Context } from 'hono';

import type { Store } from '../store';
import { denyWaiting, linkPair, listWaiting, type ApprovalLinks, type Waiting } from './approvals';
import type { BotNames } from './names';
import { isOwner, OWNER_PATH, passkeyCount } from './owner';
import {
  ALL_GONE_NOTE,
  GONE_NOTE,
  notTickedNote,
  READ_PATH,
  STOP_PATH,
  stopFailedNote,
  stoppedNote,
  WAITING_PATH,
  waitingPage,
  waitingRefusedPage,
  type WaitingBot,
  type WaitingView,
} from './owner-waiting-page';
import { FORM_PAGE_HEADERS, withWaitingCount } from './page';

/** Rows on the page. The rest are counted. */
export const WAITING_SHOWN = 10;

/**
 * The most one press on "Deny all" denies. A bot can have more waiting, since
 * its answers to each other bot have places of their own: then it takes a second press.
 */
export const STOP_AT_ONCE = 50;

export interface OwnerWaitingDeps {
  store: Store;
  now: () => Date;
  /** `undefined` when the hub has no usable secret: the page then offers no link. */
  links: ApprovalLinks | undefined;
  linkMs: number;
  /** What the owner calls each bot now. */
  names: () => Promise<BotNames>;
}

/** What waits, the one with the least time left on top. */
const byDeadline = async (store: Store, now: Date): Promise<Waiting[]> =>
  (await listWaiting(store, now.getTime())).sort(
    (a, b) => Date.parse(a.held.expires_at) - Date.parse(b.held.expires_at),
  );

/** The bots with more than one message waiting, the one with the most first. */
function botsToStop(waiting: readonly Waiting[]): WaitingBot[] {
  const byBot = new Map<string, Waiting[]>();
  for (const message of waiting) byBot.set(message.from, [...(byBot.get(message.from) ?? []), message]);
  return [...byBot]
    .filter(([, all]) => all.length > 1)
    .sort(([, a], [, b]) => b.length - a.length)
    .map(([id, all]) => {
      const answers = new Map<string, number>();
      for (const { kind, to } of all) if (kind === 'reply') answers.set(to, (answers.get(to) ?? 0) + 1);
      const own = all.filter(({ kind }) => kind === 'message').length;
      const ids = all.slice(0, STOP_AT_ONCE).map((message) => message.id);
      return { id, waiting: all.length, own, answers: [...answers].map(([to, count]) => ({ to, count })), ids };
    });
}

export function ownerWaitingRoutes(deps: OwnerWaitingDeps): Hono {
  const { store, links } = deps;
  const app = new Hono();
  const html = (c: Context, body: string, status: 200 | 400 | 403 | 409 | 500 = 200) =>
    c.body(body, status, FORM_PAGE_HEADERS);
  const signIn = (c: Context) => c.redirect(`${OWNER_PATH}/sign-in`, 303);

  const show = async (
    c: Context,
    status: 200 | 400 | 409 | 500 = 200,
    more: Pick<WaitingView, 'said' | 'unfold'> = {},
  ) => {
    const now = deps.now();
    const waiting = await byDeadline(store, now);
    return html(
      c,
      waitingPage({
        now,
        // Ids and times, and nothing a bot wrote.
        rows: waiting.slice(0, WAITING_SHOWN).map(({ id, from, to, sent_at, held }) => ({
          id,
          from,
          to,
          sent_at,
          expires_at: held.expires_at,
        })),
        waiting: waiting.length,
        bots: botsToStop(waiting),
        canRead: links !== undefined,
        passkeys: await passkeyCount(store, now),
        hasBots: (await store.listBots()).length > 0,
        names: await deps.names(),
        ...more,
      }),
      status,
    );
  };

  /** The fields of a form the owner sent from a page of this hub, or the answer to anything else. */
  const form = async (c: Context): Promise<URLSearchParams | Response> => {
    const refused = () => html(c, waitingRefusedPage(), 403);
    if (c.req.header('origin') !== new URL(c.req.url).origin) return refused();
    if (!/^application\/x-www-form-urlencoded *(;|$)/i.test(c.req.header('content-type') ?? '')) return refused();
    if (!(await isOwner(store, c.req.raw, deps.now()))) return signIn(c);
    return new URLSearchParams(await c.req.text());
  };

  app.get(OWNER_PATH, async (c) =>
    (await isOwner(store, c.req.raw, deps.now())) ? show(c) : signIn(c),
  );

  app.get(WAITING_PATH, (c) => c.redirect(OWNER_PATH, 303));
  app.get(`${WAITING_PATH}/*`, (c) => c.redirect(OWNER_PATH, 303));

  app.post(READ_PATH, async (c) => {
    const fields = await form(c);
    if (fields instanceof Response) return fields;
    if (links === undefined) return show(c, 409);
    const now = deps.now().getTime();
    const message = (await listWaiting(store, now)).find(({ id }) => id === fields.get('id'));
    if (message === undefined) return show(c, 409, { said: GONE_NOTE });
    // The page of either link shows both answers. The one that denies, so
    // that a link which gets away from here could at worst refuse a message
    // to whoever posts to it without looking.
    const { deny_path } = await linkPair(links, message, now, deps.linkMs);
    c.header('cache-control', 'no-store');
    return c.redirect(deny_path, 303);
  });

  app.post(STOP_PATH, async (c) => {
    const fields = await form(c);
    if (fields instanceof Response) return fields;
    const from = fields.get('from') ?? '';
    const listed = new Set((fields.get('ids') ?? '').split(' ').slice(0, STOP_AT_ONCE));
    const now = deps.now();
    // Only what the owner was shown or told of, and only of the bot the page
    // named: a message that came since still waits.
    const asked = (await byDeadline(store, now)).filter(
      (message) => message.from === from && listed.has(message.id),
    );
    if (asked.length === 0) return show(c, 409, { said: ALL_GONE_NOTE });
    const names = await deps.names();
    if (fields.get('stop') !== 'yes') {
      return show(c, 400, { said: notTickedNote(from, names), unfold: from });
    }
    let denied = 0;
    try {
      for (const message of asked) if (await denyWaiting(store, message, now)) denied += 1;
    } catch {
      // Each is settled and logged by itself, so what was denied stays denied
      // and the rest still wait.
      return show(c, 500, { said: stopFailedNote(from, denied, asked.length, names) });
    }
    return denied === 0
      ? show(c, 409, { said: ALL_GONE_NOTE })
      : show(c, 200, { said: stoppedNote(from, denied, names) });
  });

  return app;
}

/**
 * Puts how many messages wait into the bar of a page made for the signed-in
 * owner. Any other answer passes as it is, and so does the page if the number
 * cannot be read: it is a help, and no page depends on it.
 */
export async function countInBar(deps: Pick<OwnerWaitingDeps, 'store' | 'now'>, request: Request, response: Response): Promise<Response> {
  if (!(response.headers.get('content-type') ?? '').startsWith('text/html')) return response;
  let waiting = 0;
  try {
    if (await isOwner(deps.store, request, deps.now())) {
      waiting = await deps.store.countWaiting(deps.now().toISOString());
    }
  } catch {
    return response;
  }
  return waiting === 0 ? response : new Response(withWaitingCount(await response.text(), waiting), response);
}
