// The page that shows the owner what waits for an answer. No script. It is
// read on a phone, in a hurry: who writes to whom, how long is left, and one
// button that leads to the message.
//
// It never shows what a bot wrote, not even the topic, and it cannot: a row
// is given ids, times and nothing else. The message is on the approval page.

import { MAX_WAITING_PER_BOT } from './approvals';
import { PRODUCT_NAME } from './brand';
import { called, type BotNames } from './names';
import { escapeHtml, gettingStarted, lasting, page } from './page';

export const WAITING_PATH = '/owner/waiting';
export const READ_PATH = `${WAITING_PATH}/read`;
export const STOP_PATH = `${WAITING_PATH}/stop`;

/** What the page is told of a message that waits. */
export interface WaitingRow {
  id: string;
  from: string;
  to: string;
  /** ISO 8601. */
  sent_at: string;
  expires_at: string;
}

/** A bot with more than one message waiting, and which of them its button denies. */
export interface WaitingBot {
  id: string;
  /** How many wait in all: messages of its own, and its answers to each bot. The hub limits them apart. */
  waiting: number;
  own: number;
  answers: readonly { to: string; count: number }[];
  ids: readonly string[];
}

/** What just happened, or what to take care with. `title` is text, and the page's title: a screen reader reads it first. */
export type Said = { title: string } & ({ note: string } | { warn: string });

export interface WaitingView {
  now: Date;
  /** The rows to show, the one with the least time left on top. */
  rows: readonly WaitingRow[];
  /** How many wait in all, those not shown included. */
  waiting: number;
  bots: readonly WaitingBot[];
  /** Whether the hub can make a link to a message. */
  canRead: boolean;
  passkeys: number;
  /** Whether any bot is registered. */
  hasBots: boolean;
  /** What the owner calls each bot now. */
  names?: BotNames;
  said?: Said;
  /** The bot whose form comes unfolded: the owner pressed it, and it needs the tick. */
  unfold?: string;
}

const messages = (count: number): string => `${String(count)} message${count === 1 ? '' : 's'}`;

/** What became of a press on "Deny all". */
export function stoppedNote(from: string, denied: number, names?: BotNames): Said {
  const bot = escapeHtml(called(from, names));
  return {
    title: `denied ${messages(denied)}`,
    note: `<p>Denied: ${messages(denied)} from ${bot}. ${denied === 1 ? 'It is not' : 'None of them is'} delivered.</p><p>No rule changed. If ${bot} writes again, your rules decide as before.</p>`,
  };
}

export const stopFailedNote = (from: string, denied: number, asked: number, names?: BotNames): Said => ({
  title: 'something went wrong',
  warn: `<p>Something went wrong. Denied: ${String(denied)} of ${messages(asked)} from ${escapeHtml(called(from, names))}. The rest still wait. Try again.</p>`,
});

export const notTickedNote = (from: string, names?: BotNames): Said => ({
  title: 'nothing was denied',
  warn: `<p>Nothing was denied. <a href="#${stopId(from)}">Tick the box</a> to deny what waits from ${escapeHtml(called(from, names))}.</p>`,
});

export const GONE_NOTE: Said = {
  title: 'that message no longer waits',
  note: '<p>That message no longer waits. You answered it, or its time ran out.</p>',
};
export const ALL_GONE_NOTE: Said = {
  title: 'those messages no longer wait',
  note: '<p>Those messages no longer wait. You answered them, or their time ran out.</p>',
};

/** Where on the page the form is that stops one bot. */
const stopId = (bot: string): string => `stop-${escapeHtml(bot)}`;

function rowItem(row: WaitingRow, view: WaitingView, first: boolean): string {
  const [from, to] = [escapeHtml(called(row.from, view.names)), escapeHtml(called(row.to, view.names))];
  const left = Date.parse(row.expires_at) - view.now.getTime();
  const sent = `${lasting(view.now.getTime() - Date.parse(row.sent_at))} ago`;
  const remains = `${lasting(left)} left`;
  return `<li><div>
<p><b>${from}</b> to <b>${to}</b></p>
<p class="hint">Sent ${sent}. ${
    left < 60 * 60_000 ? `<strong>${capital(remains)}.</strong>` : `<span>${capital(remains)}.</span>`
  }</p>
</div>${
    view.canRead
      ? `\n<form method="post" action="${READ_PATH}"><input type="hidden" name="id" value="${escapeHtml(row.id)}"><button${
          first ? ' class="main"' : ''
        } type="submit" aria-label="Read it: ${from} to ${to}, sent ${sent}, ${remains}">Read it</button></form>`
      : ''
  }</li>`;
}

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

function stopForm(bot: WaitingBot, view: WaitingView): string {
  const name = escapeHtml(called(bot.id, view.names));
  const some = bot.ids.length;
  const which = some === bot.waiting ? `all ${String(some)}` : `${String(some)} of the ${String(bot.waiting)}`;
  return `<details id="${stopId(bot.id)}"${bot.id === view.unfold ? ' open' : ''}>
<summary>Deny ${which} from ${name}</summary>
<form method="post" action="${STOP_PATH}">
<input type="hidden" name="from" value="${escapeHtml(bot.id)}">
<input type="hidden" name="ids" value="${escapeHtml(bot.ids.join(' '))}">
<label class="tick"><input type="checkbox" name="stop" value="yes" required>Yes, deny ${which}. None of them is delivered.</label>
<p class="hint">This changes no rule: ${name} can still write.</p>
<button type="submit">Deny ${which}</button>
</form>
</details>`;
}

/** Past this many rows, the forms that stop a bot are below a phone's first screen, so the page says at its top that they are there. */
const SHORT_LIST = 3;

/**
 * What stands above the rows when too much waits: which bots have no place
 * left, and the way down to the forms that stop one. Nothing while the page
 * already points at a form.
 */
function tooMany(view: WaitingView): string {
  if (view.unfold !== undefined) return '';
  const isFull = (bot: WaitingBot): boolean => bot.own >= MAX_WAITING_PER_BOT;
  // Answers to one bot, while messages of its own still have a place.
  const noAnswers = (bot: WaitingBot) =>
    isFull(bot) ? [] : bot.answers.filter(({ count }) => bot.own + count >= MAX_WAITING_PER_BOT);
  const full = view.bots.filter((bot) => isFull(bot) || noAnswers(bot).length > 0);
  if (full.length > 0) {
    const most = String(MAX_WAITING_PER_BOT);
    return `<div class="warn">${full
      .map((bot) => {
        const name = escapeHtml(called(bot.id, view.names));
        const down = `<a href="#${stopId(bot.id)}">Deny all from ${name}</a>`;
        if (!isFull(bot)) {
          const askers = noAnswers(bot).map(({ to }) => escapeHtml(called(to, view.names))).join(', ');
          return `<p>${name} has no place left for answers to ${askers}. Until you answer some, new ones are blocked. ${down}</p>`;
        }
        const has = bot.own === MAX_WAITING_PER_BOT ? `${most} waiting, the most` : `${String(bot.own)} waiting, more than the ${most}`;
        return `<p>${name} has ${has} one bot may have. Until you answer some, new ones are blocked. ${down}</p>`;
      })
      .join('')}</div>\n`;
  }
  return view.canRead && view.bots.length > 0 && view.rows.length > SHORT_LIST
    ? '<p><a class="jump" href="#stops">Too many? Deny all from one bot</a></p>\n'
    : '';
}

const HUB_BUTTON = '<a class="button main" href="/owner/setup">Your hub: bots, keys and the rule file</a>';
const SHOWS_HERE = 'When a message needs your answer, it shows here.';

export function waitingPage(view: WaitingView): string {
  const { said, waiting, rows, bots } = view;
  const told = said === undefined ? '' : 'note' in said ? `<div class="note">${said.note}</div>\n` : `<div class="warn">${said.warn}</div>\n`;
  const known = `<p class="hint">${PRODUCT_NAME} knows ${String(view.passkeys)} passkey${view.passkeys === 1 ? '' : 's'} of yours.</p>`;
  const show = (title: string, body: string): string => page(`${PRODUCT_NAME}: ${said?.title ?? title}`, body, { owner: '/owner' });

  if (waiting === 0) {
    return view.hasBots
      ? show(
          'nothing is waiting',
          `<h1>Nothing is waiting for you</h1>
${told}<p>You are signed in. ${SHOWS_HERE}</p>
<p>${HUB_BUTTON}</p>
${known}`,
        )
      : // A hub with no bots yet: the owner comes from adding a passkey, and goes on to set the hub up.
        show(
          'signed in',
          `<h1>You are signed in</h1>
${told}<p>Nothing is waiting for you. ${SHOWS_HERE}</p>
<p>${HUB_BUTTON}</p>
${known}`,
        );
  }

  const rest = waiting - rows.length;
  return show(
    'waiting for you',
    `<h1>Waiting for you</h1>
${told}<p>${
      waiting === 1
        ? '1 message waits for your answer. It is not delivered until you allow it.'
        : `${messages(waiting)} wait for your answer. The one with the least time left is on top. None is delivered until you allow it.`
    }</p>
${
  view.canRead
    ? ''
    : '<p class="warn">Your hub has no approval secret, so you cannot read or allow a message here. On Cloudflare, ' +
      gettingStarted('cloudflare-secrets', 'step 2 of Getting started') +
      ` says how to add one.${bots.length === 0 ? '' : ' You can still <a href="#stops">deny all from one bot</a>.'}</p>\n`
}${tooMany(view)}<ol class="waits">
${rows.map((row, at) => rowItem(row, view, at === 0)).join('\n')}
</ol>${
      rest === 0
        ? ''
        : rest === 1
          ? '\n<p>1 more waits. It shows here once you answer one above.</p>'
          : `\n<p>${String(rest)} more wait. They show here as you answer the ones above.</p>`
    }${bots.length === 0 ? '' : `\n<section class="stops" id="stops">\n${bots.map((bot) => stopForm(bot, view)).join('\n')}\n</section>`}`,
  );
}

/** For a form this hub does not take: not from its own page, or not a form. Whoever sees it may not be the owner. */
export const waitingRefusedPage = (): string =>
  page(
    `${PRODUCT_NAME}: that did not work`,
    `<h1>That did not work</h1>
<p>Nothing changed. Open your hub and try again from there.</p>
<p><a class="button" href="/owner">See what waits for you</a></p>`,
  );
