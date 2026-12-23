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

import { Hono, type Context } from 'hono';

import type { LogEntry, Store } from '../store';
import { verifyLogPage } from '../store';
import { PRODUCT_NAME } from './brand';
import { reasonInWords } from './approval-page';
import { isOwner, OWNER_PATH } from './owner';
import { escapeHtml, FORM_PAGE_HEADERS, page, showHidden, sign, when, type Outcome } from './page';

export const LOG_PAGE_PATH = `${OWNER_PATH}/log`;

/** Entries on one page: enough to scroll on a phone, few enough to check in a request's CPU time. */
export const OWNER_LOG_PAGE = 25;

export interface OwnerLogDeps {
  store: Store;
  now: () => Date;
}

/** Text from a bot or an app, made safe to show: escaped, with hidden characters written out. */
const shown = (text: string): string => escapeHtml(showHidden(text).text);

const OUTCOME: Record<Outcome, string> = {
  allow: 'it went through',
  ask: 'it was held for you',
  block: 'it was blocked',
};

/** The stamp of a decision, as the docs name it. */
const STAMP: Record<Outcome, string> = { allow: 'Passed', ask: 'Held', block: 'Refused' };

/** What an entry's line shows. Something other than a decision has none: its line is plain. */
function outcomeOf({ event }: LogEntry): Outcome | undefined {
  if (event.type !== 'decision' && event.type !== 'approval') return undefined;
  // What the hub does not know is shown as what it was: not let through.
  return Object.hasOwn(OUTCOME, event.outcome) ? event.outcome : 'block';
}

/** One entry, in the hub's words: a sentence, and for a decision the reasons for it. */
function entryInWords(entry: LogEntry): { said: string; why?: string[] } {
  const { event } = entry;
  switch (event.type) {
    case 'decision': {
      const what = event.kind === 'reply' ? 'A reply' : 'A message';
      const to = event.to === null ? 'no bot it could name' : shown(event.to);
      const topic = event.topic === null ? '' : ` on &quot;${shown(event.topic)}&quot;`;
      return {
        said: `${what} from ${shown(event.from)} to ${to}${topic}: ${OUTCOME[outcomeOf(entry) ?? 'block']}.`,
        why: event.reasons.map((reason) => escapeHtml(reasonInWords(reason, event.outcome))),
      };
    }
    case 'approval': {
      const answer = event.reasons.some((reason) => reason.code === 'expired')
        ? 'nobody answered in time, so it was not delivered'
        : event.outcome === 'allow'
          ? 'you allowed it'
          : 'you denied it';
      return {
        said: `The ${event.kind === 'reply' ? 'reply' : 'message'} from ${shown(event.from)} to ${shown(event.to)} on &quot;${shown(event.topic)}&quot;: ${answer}.`,
      };
    }
    case 'connection':
      return {
        said: `An app connected as ${shown(event.bot)}: &quot;${shown(event.client)}&quot;${
          event.client_domain === null ? ', a name the app gave itself' : `, from ${shown(event.client_domain)}`
        }. You were sent back to ${shown(event.redirect_host)}.`,
      };
    case 'doorbell':
      return {
        said: `You ${event.change === 'removed' ? 'removed' : event.change === 'replaced' ? 'replaced' : 'set'} the doorbell of ${shown(event.bot)}.`,
      };
    default:
      return { said: 'Something this page cannot show yet.' };
  }
}

/** One entry of the list: its line and signal, what became of it and when, its words, and its number. */
function entryItem(entry: LogEntry): string {
  const outcome = outcomeOf(entry);
  const { said, why = [] } = entryInWords(entry);
  return `<li value="${String(entry.seq)}">${outcome === undefined ? '<div class="sign"></div>' : sign(outcome)}<div>
<p class="at">${
    outcome === undefined ? '' : `<span class="stamp" data-state="${outcome}">${STAMP[outcome]}</span> `
  }${when(entry.event.at)}</p>
<p>${said} <span class="hint">Entry ${String(entry.seq)}</span></p>${
    why.length === 0 ? '' : `\n<ul>${why.map((reason) => `<li>${reason}</li>`).join('')}</ul>`
  }
</div></li>`;
}

export function logPage(view: {
  entries: LogEntry[];
  check: Awaited<ReturnType<typeof verifyLogPage>>;
  nextBefore?: number;
  first: boolean;
  /** Whether this page leads on to the newer page the owner came from. Absent on the newest page. */
  joins?: boolean;
}): string {
  /** What is wrong with the page, for the top, or else what it proves, for the end. */
  const fits = (): { wrong: string } | { proves: string } => {
    if (!view.check.ok) {
      return {
        wrong: `<p class="warn">This page of the log was changed or is missing entries, at entry ${String(view.check.seq)}. Keep a copy, and do not trust what it says.</p>\n`,
      };
    }
    if (view.entries.length === 0) return { proves: '' };
    const within =
      view.check.from === undefined
        ? 'Every entry up to here fits the chain from the very first one.'
        : 'The entries on this page fit together.';
    if (view.joins === false) {
      return {
        wrong: `<p class="warn">${within} But they do not lead on to the newer page you came from: an entry between them was changed or removed. Keep a copy, and do not trust what it says.</p>\n`,
      };
    }
    const joined = view.joins === true ? ' They lead on to the newer page you came from.' : '';
    const newest = view.first ? ' A page cannot show whether newer entries were cut away.' : '';
    return { proves: `\n<div class="hint">\n<p>${within}${joined}${newest}</p>\n</div>` };
  };
  const check = fits();
  const list =
    view.entries.length === 0
      ? `<p>${view.first ? 'Nothing has happened yet.' : 'There is nothing before this.'}</p>`
      : `<ol class="log" reversed>\n${[...view.entries].reverse().map(entryItem).join('\n')}\n</ol>`;
  return page(
    `${PRODUCT_NAME}: what happened`,
    `<h1>What happened</h1>
<p>Newest first. The log never keeps what a message said. Names, topics and app names are as bots and apps gave them.</p>
${'wrong' in check ? check.wrong : ''}${list}${
      view.nextBefore === undefined
        ? ''
        : `\n<p><a class="button" href="${LOG_PAGE_PATH}?before=${String(view.nextBefore)}">Older</a></p>`
    }${view.first ? '' : `\n<p><a href="${LOG_PAGE_PATH}">Back to the newest</a></p>`}${'proves' in check ? check.proves : ''}`,
    { owner: LOG_PAGE_PATH },
  );
}

export function ownerLogRoutes(deps: OwnerLogDeps): Hono {
  const app = new Hono();
  const html = (c: Context, body: string, status: 200 | 400 = 200) => c.body(body, status, FORM_PAGE_HEADERS);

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
          `<h1>What happened</h1>\n<p>There is no such page of the log.</p>\n<p><a class="button" href="${LOG_PAGE_PATH}">Back to the newest</a></p>`,
          { owner: LOG_PAGE_PATH },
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
        ...(joins === undefined ? {} : { joins }),
      }),
    );
  });

  return app;
}
