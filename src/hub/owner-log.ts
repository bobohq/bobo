// The owner's log page, behind the passkey: what the hub decided, newest
// first, a page at a time, for an owner with only a phone. It only reads.
//
//   GET /owner/log               -> the newest page
//   GET /owner/log?before=<seq>  -> the page before that entry
//
// What a page can prove, and the page says no more: a page from the first
// entry fits the chain from the start; a later page fits together within
// itself, and an older page joins the newer one the owner came from, by one
// more entry read, the newer page's first, whose `prev` must be this page's
// last hash. No page can show that the newest entries were cut away.
//
// Each page is read with `readLogBackward` and checked with `verifyLogPage`,
// so a page costs the same on a hub used for years as on a new one. Names,
// topics and app names come from bots and apps, so all of it is escaped, and
// characters that hide or turn text around are written out.
//
// An entry holds a bot's id and never its display name. The page puts the
// name the rule file gives now after the id, as "now", so that nobody reads
// it as something the log recorded.

import { Hono, type Context } from 'hono';

import type { LogEntry, Store } from '../store';
import { verifyLogPage } from '../store';
import { PRODUCT_NAME } from './brand';
import { escapeHtml, PAGE_HEADERS, PAGE_STYLE, reasonInWords, showHidden } from './approval-page';
import { called, type BotNames } from './names';
import { isOwner, OWNER_PATH } from './owner';

export const LOG_PAGE_PATH = `${OWNER_PATH}/log`;

/** Entries on one page: enough to scroll on a phone, few enough to check in a request's CPU time. */
export const OWNER_LOG_PAGE = 25;

export interface OwnerLogDeps {
  store: Store;
  now: () => Date;
  /** What the owner calls each bot now. */
  names?: () => Promise<BotNames>;
}

const HEADERS: Record<string, string> = { ...PAGE_HEADERS, 'content-type': 'text/html; charset=utf-8' };

const page = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;

/** Text from a bot or an app, made safe to show: escaped, with hidden characters written out. */
const shown = (text: string): string => escapeHtml(showHidden(text).text);

/** `2026-12-01T10:00:00.000Z` as `2026-12-01 10:00 UTC`. */
const when = (at: string): string =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at) ? `${at.slice(0, 10)} ${at.slice(11, 16)} UTC` : shown(at);

const OUTCOME: Record<string, string> = {
  allow: 'it went through',
  ask: 'it waited for you',
  block: 'it was blocked',
};

/** One entry, in the hub's words. */
export function entryInWords(entry: LogEntry, names?: BotNames): string {
  const { event } = entry;
  // The names of today, marked as such: the entry itself holds only ids.
  const now: BotNames = new Map(Array.from(names ?? [], ([id, name]) => [id, `now ${name}`]));
  const bot = (id: string): string => shown(called(id, now));
  const head = `<p><b>${when(event.at)}</b>`;
  switch (event.type) {
    case 'decision': {
      const what = event.kind === 'reply' ? 'A reply' : 'A message';
      const to = event.to === null ? 'no bot it could name' : bot(event.to);
      const topic = event.topic === null ? '' : ` on &quot;${shown(event.topic)}&quot;`;
      const reasons = event.reasons
        .map((reason) => `<li>${escapeHtml(reasonInWords(reason, event.outcome, now))}</li>`)
        .join('');
      // The first one went through or waits, so "blocked" would sound like a fault.
      const again = event.reasons.some((reason) => reason.code === 'duplicate');
      const became = again ? 'it was not sent again' : (OUTCOME[event.outcome] ?? 'it was blocked');
      return `${head}<br>${what} from ${bot(event.from)} to ${to}${topic}: ${became}.</p>${
        reasons === '' ? '' : `\n<ul>${reasons}</ul>`
      }`;
    }
    case 'approval': {
      const answer = event.reasons.some((reason) => reason.code === 'expired')
        ? 'nobody answered in time, so it was not delivered'
        : event.outcome === 'allow'
          ? 'you allowed it'
          : 'you denied it';
      return `${head}<br>The ${event.kind === 'reply' ? 'reply' : 'message'} from ${bot(event.from)} to ${bot(event.to)} on &quot;${shown(event.topic)}&quot;: ${answer}.</p>`;
    }
    case 'connection':
      return `${head}<br>An app connected as ${bot(event.bot)}: &quot;${shown(event.client)}&quot;${
        event.client_domain === null ? ', a name the app gave itself' : `, from ${shown(event.client_domain)}`
      }. You were sent back to ${shown(event.redirect_host)}.</p>`;
    case 'doorbell':
      return `${head}<br>You ${event.change === 'removed' ? 'removed' : event.change === 'replaced' ? 'replaced' : 'set'} the doorbell of ${bot(event.bot)}.</p>`;
    default:
      return `${head}<br>Something this page cannot show yet.</p>`;
  }
}

export function logPage(view: {
  entries: LogEntry[];
  check: Awaited<ReturnType<typeof verifyLogPage>>;
  nextBefore?: number;
  first: boolean;
  /** Whether this page leads on to the newer page the owner came from. Absent on the newest page. */
  joins?: boolean;
  /** What the owner calls each bot now. */
  names?: BotNames;
}): string {
  const fits = (): string => {
    if (!view.check.ok) {
      return `<p class="warn">This page of the log was changed or is missing entries, at entry ${String(view.check.seq)}. Keep a copy, and do not trust what it says.</p>`;
    }
    if (view.entries.length === 0) return '';
    const within =
      view.check.from === undefined
        ? 'Every entry up to here fits the chain from the very first one.'
        : 'The entries on this page fit together.';
    if (view.joins === false) {
      return `<p class="warn">${within} But they do not lead on to the newer page you came from: an entry between them was changed or removed. Keep a copy, and do not trust what it says.</p>`;
    }
    const joined = view.joins === true ? ' They lead on to the newer page you came from.' : '';
    const newest = view.first ? ' A page cannot show whether newer entries were cut away.' : '';
    return `<p>${within}${joined}${newest}</p>`;
  };
  const check = fits();
  const list =
    view.entries.length === 0
      ? `<p>${view.first ? 'Nothing has happened yet.' : 'There is nothing before this.'}</p>`
      : `<ol reversed>\n${[...view.entries]
          .reverse()
          .map((entry) => `<li value="${String(entry.seq)}">${entryInWords(entry, view.names)}</li>`)
          .join('\n')}\n</ol>`;
  return page(
    `${PRODUCT_NAME}: what happened`,
    `<h1>What happened</h1>
<p>Newest first. Names, topics and app names are as bots and apps gave them.${
      view.names === undefined || view.names.size === 0
        ? ''
        : ' The log keeps a bot’s id. The name after it, marked now, is from your rule file today.'
    }</p>
${check}
${list}
${view.nextBefore === undefined ? '' : `<p><a href="${LOG_PAGE_PATH}?before=${String(view.nextBefore)}">Older</a></p>\n`}<p><a href="${OWNER_PATH}/setup">Your hub</a></p>`,
  );
}

export function ownerLogRoutes(deps: OwnerLogDeps): Hono {
  const app = new Hono();
  const html = (c: Context, body: string, status: 200 | 400 = 200) => c.body(body, status, HEADERS);

  app.get(LOG_PAGE_PATH, async (c) => {
    if (!(await isOwner(deps.store, c.req.raw, deps.now()))) {
      return c.redirect(`${OWNER_PATH}/sign-in?next=${encodeURIComponent(LOG_PAGE_PATH)}`, 303);
    }
    const given = c.req.query('before');
    const before = given === undefined ? undefined : /^[1-9][0-9]{0,15}$/.test(given) ? Number(given) : NaN;
    if (before !== undefined && !(before <= Number.MAX_SAFE_INTEGER)) {
      return html(
        c,
        page(
          `${PRODUCT_NAME}: what happened`,
          `<h1>What happened</h1>\n<p><a href="${LOG_PAGE_PATH}">Back to the newest</a></p>`,
        ),
        400,
      );
    }
    // An older page is read with one entry more: the first entry of the newer
    // page, to prove that this page leads on to it.
    const read = await deps.store.readLogBackward(
      before === undefined ? { limit: OWNER_LOG_PAGE } : { limit: OWNER_LOG_PAGE + 1, before: before + 1 },
    );
    const joiner = before !== undefined && read[0]?.seq === before ? read[0] : undefined;
    const newestFirst = (joiner === undefined ? read : read.slice(1)).slice(0, OWNER_LOG_PAGE);
    const entries = [...newestFirst].reverse();
    const check = await verifyLogPage(entries);
    const names = await deps.names?.();
    const oldest = entries[0]?.seq;
    const last = entries.at(-1);
    const joins =
      before === undefined || last === undefined
        ? undefined
        : joiner !== undefined && last.seq === before - 1 && check.ok && joiner.prev === check.head;
    return html(
      c,
      logPage({
        entries,
        check,
        ...(oldest !== undefined && oldest > 1 ? { nextBefore: oldest } : {}),
        first: before === undefined,
        ...(names === undefined ? {} : { names }),
        ...(joins === undefined ? {} : { joins }),
      }),
    );
  });

  return app;
}
