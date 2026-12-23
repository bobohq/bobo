// The owner's setup page, behind the passkey: what the setup routes do from
// a terminal, done from a phone. The owner sees the address to give the
// bots, makes a key for a bot the rule file lists, and pastes a rule file to
// put in use.
//
//   GET  /owner/setup       -> the page
//   POST /owner/setup/rules -> puts a pasted rule file in use
//   POST /owner/setup/key   -> a new key for a bot, shown once
//   POST /owner/setup/name  -> changes a bot's name in the rule file in use, or removes it
//   POST /owner/setup/telegram/start  -> a link that pairs the owner's Telegram chat
//   POST /owner/setup/telegram/finish -> keeps the chat that pressed Start with it
//   POST /owner/setup/telegram/stop   -> no more notices, until the owner pairs again
//   POST /owner/setup/doorbell        -> sets or replaces a bot's doorbell
//   POST /owner/setup/doorbell/remove -> removes it
//
// Every answer needs the owner's session. A form is taken only from a page of
// this hub (its Origin header), so another site cannot send one. A rule file
// goes through the same `parseRuleFile` and `putRulesInUse` as
// `PUT /setup/rules`, and replaces the file in use only if that file is still
// the one the page was made with. A bot's name is part of that file, so changing
// it goes the same way (bot-names.ts edits the text). A key replaces a bot's old key only when the
// owner ticks that the old one stops working. Telegram is paired as
// `POST /setup/telegram/start` and `finish` do it, with `telegram.ts`; the
// routes exist only where the hub has a Telegram bot token. A doorbell's key is
// sealed in the store (doorbell-keep.ts) and never shown again; one set with
// `DOORBELLS` wins and cannot be changed here.

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { sha256Hex, type Store } from '../store';
import { PRODUCT_NAME } from './brand';
import { compareRuleFiles, withName, type BotId } from '../policy';
import { nameForm, renameBot, typedName } from './bot-names';
import { isDoorbellUrl, MAX_KEY_LENGTH, MAX_URL_LENGTH, RING_HINT } from './doorbell';
import type { DoorbellKeeper } from './doorbell-keep';
import { appsOf, MAX_APPS_COUNTED } from './connect';
import { hasKey, registerBot } from './keys';
import { isBotId } from './names';
import { isOwner, OWNER_PATH } from './owner';
import { escapeHtml, foldedFile, FORM_PAGE_HEADERS, gettingStarted, page } from './page';
import { botsInRuleFile, replaceRulesInUse } from './registration';
import { MAX_RULE_FILE_BYTES, parseRuleFile, type RuleFileProblem } from './rules';
import { finishPairing, forgetOwnerChat, hasOwnerChat, startPairing, type TelegramDeps } from './telegram';

export const SETUP_PAGE_PATH = `${OWNER_PATH}/setup`;

export interface OwnerSetupDeps {
  store: Store;
  now: () => Date;
  /** The rule file in use, as written. `undefined` if there is none yet. */
  readRulesText?: () => string | undefined | Promise<string | undefined>;
  /** Puts a rule file in use. Without it the page shows the file but cannot change it. */
  writeRules?: (text: string) => void | Promise<void>;
  /** The hub's Telegram bot. Without it the page says notices are off, and how to turn them on. */
  telegram?: TelegramDeps;
  /** Doorbells: the bots `DOORBELLS` names, and the keeper of those set here, if the hub can seal keys. */
  doorbells?: { fromComputer: ReadonlySet<BotId>; keeper?: DoorbellKeeper };
}

/** A pairing link, as `startPairing` makes it: the owner's bot, and a one-time code. */
const PAIRING_LINK = /^https:[/][/]t[.]me[/][A-Za-z][A-Za-z0-9_]{3,31}[?]start=[0-9a-f]{32}$/;

/** A pasted rule file, escaped in a form, with room for the other fields. */
const MAX_FORM_BYTES = 4 * MAX_RULE_FILE_BYTES;
const TOO_LARGE = `The rule file is larger than ${String(MAX_RULE_FILE_BYTES / 1024)} KiB, the most that is read`;

/** What `pasted` would change in the file in use, in sentences; `undefined` if the paste cannot be read. */
function changedBy(inUse: string | undefined, pasted: string): SetupView['changes'] {
  const next = parseRuleFile(pasted);
  if (!next.ok) return undefined;
  const now = inUse === undefined ? undefined : parseRuleFile(inUse);
  const changes = compareRuleFiles(now?.ok === true ? now.rules : undefined, next.rules);
  return {
    added: changes.added.map((s) => s.text),
    removed: changes.removed.map((s) => s.text),
    widens: changes.widens,
  };
}

/** What the setup page shows. */
export interface SetupView {
  /** The hub's own origin, for the address the bots connect to. */
  origin: string;
  /**
   * The bots of the rule file in use: the name of each that has one, whether
   * it has a key someone was shown, and how many apps are connected as it, up
   * to `MAX_APPS_COUNTED`. `typed` is a name the owner typed that was refused.
   */
  bots: { id: string; name?: string; hasKey: boolean; apps: number; typed?: string }[];
  /** The text in the box: the file in use, or what the owner pasted and was not put in use. */
  text: string;
  /** A fingerprint of the file in use when the page was made. */
  fingerprint: string;
  canWrite: boolean;
  /** The hub's own words at the top: what just happened, and what to do next, if anything. */
  notice?: { text: string; warn: boolean; next?: string };
  /** The problem with a pasted file, if it was not put in use. */
  problem?: RuleFileProblem;
  /**
   * The file in use, shown beside a paste that was not put in use because the
   * file changed since: the owner compares before putting the paste in use.
   */
  inUse?: string;
  /** Beside `inUse`: what the pasted file would change, in sentences, if it can be read. */
  changes?: { added: string[]; removed: string[]; widens: boolean };
  /**
   * Notices on Telegram: `undefined` where the hub has no Telegram bot token.
   * `link` is a pairing link the owner has yet to open.
   */
  telegram?: { paired: boolean; link?: string };
  /**
   * Doorbells: `on` if doorbells can be set here. For each bot, `computer` if
   * `DOORBELLS` sets it, or the host it rings and whether its key still opens.
   */
  doorbells?: { on: boolean; bots: Record<string, 'computer' | { host: string; opens: boolean }> };
}

/** The fields of a doorbell, and the button. `bot` is a plain name, so it can be part of an id. */
const doorbellForm = (
  bot: string,
  replace: boolean,
): string => `<form method="post" action="${SETUP_PAGE_PATH}/doorbell">
<input type="hidden" name="bot" value="${escapeHtml(bot)}">
<label for="url-${escapeHtml(bot)}">Webhook address</label>
<input type="url" id="url-${escapeHtml(bot)}" name="url" aria-label="Webhook address of ${escapeHtml(bot)}" required maxlength="${String(MAX_URL_LENGTH)}" autocomplete="off" autocapitalize="off" spellcheck="false">
<label for="key-${escapeHtml(bot)}">Webhook key</label>
<p class="hint" id="key-hint-${escapeHtml(bot)}">It comes with the webhook address. It is not the key this hub makes for the bot.</p>
<input type="password" id="key-${escapeHtml(bot)}" name="key" aria-label="Webhook key of ${escapeHtml(bot)}" aria-describedby="key-hint-${escapeHtml(bot)}" required maxlength="${String(MAX_KEY_LENGTH)}" autocomplete="off">
${
  replace
    ? `<label class="tick"><input type="checkbox" name="replace" value="yes" required> Yes, stop the old doorbell</label>
<button type="submit">Replace doorbell</button>`
    : '<button type="submit">Set doorbell</button>'
}
</form>`;

const DOORBELL =
  '<p class="hint">A doorbell wakes a bot that runs only when something starts it. Most bots need none. When a message reaches the bot, your hub calls its webhook. The call says only that there is mail.</p>';

/** A bot's doorbell, folded under its state. A key is never shown, not even in part. */
function doorbellPart(id: string, doorbells: NonNullable<SetupView['doorbells']>): string {
  const state = doorbells.bots[id];
  const fold = (now: string, inside: string, open = false): string =>
    `\n<details${open ? ' open' : ''}>\n<summary aria-label="Doorbell: ${now}, for ${escapeHtml(id)}">Doorbell: ${now}</summary>\n${DOORBELL}\n${inside}${
      doorbells.on && state !== 'computer'
        ? `\n<p class="hint">If the webhook wants words of its own, paste these:</p>\n<pre>${escapeHtml(RING_HINT)}</pre>`
        : ''
    }\n</details>`;
  if (state === 'computer') return fold('set', '<p>Set from the computer, so it is changed there.</p>');
  if (!doorbells.on) return '';
  if (state === undefined) return fold('none', doorbellForm(id, false));
  const now = state.opens
    ? `<p>Rings a webhook at ${escapeHtml(state.host)}. A key is set.</p>`
    : '<p class="warn">Cannot ring: its key no longer opens, as when your hub’s approval secret changed. Set it again.</p>';
  return fold(
    state.opens ? 'set' : 'cannot ring',
    `${now}
${doorbellForm(id, true)}
<form method="post" action="${SETUP_PAGE_PATH}/doorbell/remove">
<input type="hidden" name="bot" value="${escapeHtml(id)}">
<label class="tick"><input type="checkbox" name="remove" value="yes" required> Yes, stop the doorbell</label>
<button type="submit">Remove doorbell</button>
</form>`,
    !state.opens,
  );
}

/** How a bot is connected: by a key, by apps the owner let in, by both, or not yet. */
function connection(bot: SetupView['bots'][number]): string {
  const apps = bot.apps >= MAX_APPS_COUNTED ? `${String(MAX_APPS_COUNTED)} or more` : String(bot.apps);
  const parts = [
    bot.hasKey ? 'Has a key.' : '',
    bot.apps === 0 ? '' : `Connected: ${apps} app${bot.apps === 1 ? '' : 's'}.`,
  ].filter((part) => part !== '');
  return parts.length === 0 ? 'Not connected yet.' : parts.join(' ');
}

/**
 * One bot: its id and name, how it is connected, the button that makes a key,
 * its doorbell, and the form that changes its name where the hub can write the
 * rule file (`fingerprint` is that of the file on the page). Every card has the same buttons, so each says for which bot
 * it is to whoever hears the page instead of seeing it.
 */
function botCard(bot: SetupView['bots'][number], doorbells: SetupView['doorbells'], fingerprint?: string): string {
  const id = escapeHtml(bot.id);
  const form = (inside: string): string => `<form method="post" action="${SETUP_PAGE_PATH}/key">
<input type="hidden" name="bot" value="${id}">
${inside}
</form>`;
  const fold = (words: string, inside: string): string =>
    `<details>\n<summary aria-label="${words}, for ${id}">${words}</summary>\n${inside}\n</details>`;
  const makeKey = form(`<button type="submit" aria-label="Make a key for ${id}">Make a key</button>`);
  const key = bot.hasKey
    ? fold(
        'Replace its key',
        form(`<label class="tick"><input type="checkbox" name="replace" value="yes" required> Yes, stop the old key</label>
<button type="submit" aria-label="Make a new key for ${id}">Make a new key</button>`),
      )
    : bot.apps > 0
      ? fold('Give it a key too', makeKey)
      : makeKey;
  // A name that was refused stays in sight, with what the owner typed.
  const words = bot.name === undefined ? 'Give it a name' : 'Change its name';
  const rename =
    fingerprint === undefined
      ? ''
      : `\n<details${bot.typed === undefined ? '' : ' open'}>\n<summary aria-label="${words}, for ${id}">${words}</summary>\n${nameForm(`${SETUP_PAGE_PATH}/name`, bot, fingerprint)}\n</details>`;
  return `<div class="card bot" role="group" aria-labelledby="bot-${id}" data-connected="${bot.hasKey || bot.apps > 0 ? 'yes' : 'no'}">
<h3 id="bot-${id}">${escapeHtml(withName(bot.id, bot.name))}</h3>
<p>${connection(bot)}</p>
${key}${doorbells === undefined ? '' : doorbellPart(bot.id, doorbells)}${rename}
</div>`;
}

/** The Telegram part of the page: off, on, or half way through pairing. */
function telegramPart(telegram: SetupView['telegram']): string {
  if (telegram === undefined) {
    return `<p>Off. Your hub has no Telegram bot token, so it cannot tell you when a message waits for you. ${gettingStarted('cloudflare-held', 'Step 8 of Getting started')} says how to give it one.</p>`;
  }
  if (telegram.link !== undefined) {
    return `<p>Open this link on the phone that has Telegram, and press <strong>Start</strong> there. Then come back and tap <strong>Done</strong>. The link works for 15 minutes.</p>
<p><a class="button main" href="${escapeHtml(telegram.link)}">Open Telegram</a></p>
<form method="post" action="${SETUP_PAGE_PATH}/telegram/finish">
<input type="hidden" name="link" value="${escapeHtml(telegram.link)}">
<button type="submit">Done</button>
</form>`;
  }
  if (telegram.paired) {
    return `<p>On. Your hub tells you on Telegram when a message waits for you. A notice never says what the message says.</p>
<form method="post" action="${SETUP_PAGE_PATH}/telegram/stop">
<label class="tick"><input type="checkbox" name="stop" value="yes" required> Yes, stop the notices</label>
<button type="submit">Stop notices</button>
</form>`;
  }
  return `<p>Off. Pair your Telegram chat, and your hub tells you there when a message waits for you.</p>
<form method="post" action="${SETUP_PAGE_PATH}/telegram/start">
<button type="submit">Pair Telegram</button>
</form>`;
}

const list = (items: string[]): string =>
  `<ul>\n${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('\n')}\n</ul>\n`;

/** The file in use now, and what the paste would change in it, for an owner who must choose between them. */
function changedSince(inUse: string, changes: SetupView['changes']): string {
  let what = '';
  if (changes !== undefined) {
    if (changes.added.length === 0 && changes.removed.length === 0) {
      what = '<p>Yours says the same as the file in use now.</p>\n';
    } else {
      if (changes.widens) what += '<p class="warn">Yours lets more through than the file in use now.</p>\n';
      if (changes.added.length > 0) what += `<h3>Yours adds</h3>\n${list(changes.added)}`;
      if (changes.removed.length > 0) what += `<h3>Yours removes</h3>\n${list(changes.removed)}`;
    }
  }
  return `${what}${foldedFile('Your rule file now', inUse, true)}`;
}

/** What is wrong with a pasted file, in one sentence of the hub's. The message names the line, where there is one. */
function notInUse(problem: RuleFileProblem): string {
  // The last sentence of some names a file of the repository, which an owner on a phone does not have.
  return `Not put in use: ${problem.message.replace(/\. See docs\/\S+$/, '').replace(/\.$/, '')}.`;
}

export function setupPage(view: SetupView): string {
  const { bots, doorbells, notice, problem, telegram } = view;
  const pairing = telegram?.link !== undefined;
  // What the owner is in the middle of comes first, right where the page opens.
  const fileFirst = bots.length === 0 || problem !== undefined || view.inUse !== undefined;
  const said =
    (notice === undefined
      ? ''
      : notice.warn
        ? `<p class="warn">${escapeHtml(notice.text)}</p>\n`
        : `<div class="note"><p>${escapeHtml(notice.text)}</p>${
            notice.next === undefined ? '' : `<p>${escapeHtml(notice.next)}</p>`
          }</div>\n`) +
    (problem === undefined
      ? ''
      : `<p class="warn" id="problem">${escapeHtml(notInUse(problem))}</p>\n<p>Your rules stay as they were. Correct the file here and try again.</p>\n`);

  const address = `<section>
<h2>The address for your bots</h2>
<pre>${escapeHtml(`${view.origin}/mcp`)}</pre>
<p>Add it to a bot as a custom connector and sign in with your passkey, or give it to the bot together with a key.</p>
</section>`;
  const yourBots =
    bots.length === 0
      ? ''
      : `<section>
<h2>Your bots</h2>
<p>Make a key for each bot that signs in with one. A bot that signs in with your passkey needs none. To add or remove a bot, change <a href="#rule-file">your rule file</a>.</p>
${bots.map((bot) => botCard(bot, doorbells, view.canWrite ? view.fingerprint : undefined)).join('\n')}
${
  doorbells === undefined || doorbells.on
    ? ''
    : '<p class="hint">Doorbells cannot be set on this page: your hub has no approval secret to seal their keys with.</p>\n'
}</section>`;
  const rules = view.canWrite
    ? `<form method="post" action="${SETUP_PAGE_PATH}/rules">
<input type="hidden" name="rules" value="${escapeHtml(view.fingerprint)}">
<textarea name="text" class="code" wrap="off" rows="16" maxlength="${String(MAX_RULE_FILE_BYTES)}" autocapitalize="off" spellcheck="false" aria-label="Rule file"${problem === undefined ? '' : ' aria-invalid="true"'} aria-describedby="${problem === undefined ? '' : 'problem '}rule-file-hint">${escapeHtml(view.text)}</textarea>
<p class="hint" id="rule-file-hint">A long line runs on to the right: move the text sideways to read it.</p>
<button type="submit"${fileFirst && !pairing ? ' class="main"' : ''}>Put in use</button>
</form>${view.inUse === undefined ? '' : `\n${changedSince(view.inUse, view.changes)}`}`
    : `<p>This hub reads its rule file from its own disk, so it is changed there, not here.</p>
<pre>${escapeHtml(view.text)}</pre>`;
  const file = `<section class="file" id="rule-file">
<h2>Your rule file</h2>
<p>${
    bots.length === 0
      ? 'Your rule file lists no bots yet. The file names your bots and says who may write to whom. Paste one here: ' + gettingStarted('cloudflare-rules', 'step 4 of Getting started') + ' says where to find one.'
      : 'It names your bots and says who may write to whom.'
  }</p>
${rules}
</section>`;
  const notices = `<section>
<h2>Notices on Telegram</h2>
${telegramPart(telegram)}
</section>`;

  const parts = fileFirst
    ? [file, address, yourBots, notices]
    : pairing
      ? [notices, address, yourBots, file]
      : [address, yourBots, file, notices];
  return page(
    `${problem === undefined && view.inUse === undefined ? '' : 'Not put in use: '}${PRODUCT_NAME}: your hub`,
    `<h1>Your hub</h1>
${said}<div class="hub">
${parts.filter((part) => part !== '').join('\n')}
</div>`,
    { owner: SETUP_PAGE_PATH },
  );
}

/** The one time a key is shown. */
export function keyPage(bot: string, key: string, origin: string): string {
  return page(
    `${PRODUCT_NAME}: a key for ${bot}`,
    `<h1>A key for ${escapeHtml(bot)}</h1>
<p class="warn">Copy it now. ${PRODUCT_NAME} keeps only a fingerprint of it, so it is never shown again.</p>
<pre>${escapeHtml(key)}</pre>
<p class="hint">Press and hold the key to select all of it, then choose Copy.</p>
<h2>Where it goes</h2>
<p>Give it to ${escapeHtml(bot)} with the address of your hub:</p>
<pre>${escapeHtml(`${origin}/mcp`)}</pre>
<p>In the bot's settings, the key goes where it asks for a token or an API key. If it asks for a header instead, the name is <code>Authorization</code> and the value is <code>Bearer</code>, a space and the key.</p>
<p><a class="button" href="${SETUP_PAGE_PATH}">I copied it. Back to your hub</a></p>`,
    { owner: SETUP_PAGE_PATH },
  );
}

/** One refusal for a form this page did not send, or from someone not signed in. */
export function setupFailedPage(): string {
  return page(
    `${PRODUCT_NAME}: that did not work`,
    `<h1>That did not work</h1>
<p>Nothing changed. Sign in, open your hub and try again.</p>
<p><a class="button" href="${SETUP_PAGE_PATH}">Open your hub</a></p>`,
  );
}

export function ownerSetupRoutes(deps: OwnerSetupDeps): Hono {
  const { store } = deps;
  const app = new Hono();
  const html = (c: Context, body: string, status: 200 | 400 | 403 | 409 | 413 | 502 = 200) =>
    c.body(body, status, FORM_PAGE_HEADERS);
  const failed = (c: Context, status: 400 | 403 = 403) => html(c, setupFailedPage(), status);

  const textInUse = async (): Promise<string | undefined> => (await deps.readRulesText?.()) ?? undefined;
  const fingerprint = async (text: string | undefined): Promise<string> =>
    sha256Hex(text === undefined ? 'none' : `text:${text}`);

  /** The bots the rule file in use lists, with how each is connected. */
  const botsNow = async (text: string | undefined) => {
    if (text === undefined) return [];
    const parsed = parseRuleFile(text);
    if (!parsed.ok) return [];
    const at = deps.now().getTime();
    return Promise.all(
      botsInRuleFile(parsed.rules).map(async ({ id, name }) => ({
        id,
        ...(name === undefined ? {} : { name }),
        hasKey: await hasKey(store, id, at),
        apps: await appsOf(store, id, at),
      })),
    );
  };

  /** What the page may show of each listed bot's doorbell. */
  const doorbellsNow = async (bots: { id: string }[]): Promise<NonNullable<SetupView['doorbells']>> => {
    const { fromComputer, keeper } = deps.doorbells ?? { fromComputer: new Set<BotId>() };
    // No prototype: a bot may be named `constructor`.
    const shown = Object.create(null) as NonNullable<SetupView['doorbells']>['bots'];
    for (const { id } of bots) {
      if (!isBotId(id)) continue;
      if (fromComputer.has(id)) {
        shown[id] = 'computer';
        continue;
      }
      const kept = await keeper?.shown(id);
      if (kept !== undefined) shown[id] = { host: new URL(kept.url).host, opens: kept.opens };
    }
    return { on: keeper !== undefined, bots: shown };
  };

  /** A bot the rule file in use lists, by the id a form gave; `undefined` if none. */
  const listedBot = async (id: string, inUse?: string) => {
    const text = inUse ?? (await textInUse());
    const parsed = text === undefined ? undefined : parseRuleFile(text);
    return parsed?.ok === true && isBotId(id) ? botsInRuleFile(parsed.rules).find((each) => each.id === id) : undefined;
  };

  const show = async (
    c: Context,
    more: {
      notice?: SetupView['notice'];
      problem?: RuleFileProblem;
      pasted?: string;
      showInUse?: boolean;
      link?: string;
      typed?: { bot: BotId; name: string };
    } = {},
    status: 200 | 400 | 409 | 413 | 502 = 200,
  ) => {
    const text = await textInUse();
    const { typed } = more;
    const bots = (await botsNow(text)).map((bot) => (bot.id === typed?.bot ? { ...bot, typed: typed.name } : bot));
    const changes = more.showInUse === true && more.pasted !== undefined ? changedBy(text, more.pasted) : undefined;
    return html(
      c,
      setupPage({
        origin: new URL(c.req.url).origin,
        bots,
        text: more.pasted ?? text ?? '',
        fingerprint: await fingerprint(text),
        canWrite: deps.writeRules !== undefined,
        ...(more.notice === undefined ? {} : { notice: more.notice }),
        ...(more.problem === undefined ? {} : { problem: more.problem }),
        ...(more.showInUse === true ? { inUse: text ?? '' } : {}),
        ...(changes === undefined ? {} : { changes }),
        ...(deps.doorbells === undefined ? {} : { doorbells: await doorbellsNow(bots) }),
        ...(deps.telegram === undefined
          ? {}
          : {
              telegram: {
                paired: await hasOwnerChat(store, deps.now().getTime()),
                ...(more.link === undefined ? {} : { link: more.link }),
              },
            }),
      }),
      status,
    );
  };

  /** Whether the request is the owner's, sent as a form from a page of this hub. */
  const fromOwner = async (c: Context): Promise<boolean> => {
    if (c.req.header('origin') !== new URL(c.req.url).origin) return false;
    const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/x-www-form-urlencoded') return false;
    return isOwner(store, c.req.raw, deps.now());
  };

  /** The form, if the request is the owner's, from a page of this hub; otherwise `undefined`. */
  const form = async (c: Context): Promise<URLSearchParams | undefined> =>
    (await fromOwner(c)) ? new URLSearchParams(await c.req.text()) : undefined;

  const limit = bodyLimit({ maxSize: MAX_FORM_BYTES, onError: (c) => failed(c, 400) });
  // A paste too large to read gets the owner's page back with the reason; anyone else, nothing more.
  const pasteLimit = bodyLimit({
    maxSize: MAX_FORM_BYTES,
    onError: async (c) =>
      (await fromOwner(c)) ? show(c, { problem: { kind: 'too_large', message: TOO_LARGE } }, 413) : failed(c, 400),
  });

  app.get(SETUP_PAGE_PATH, async (c) => {
    if (!(await isOwner(store, c.req.raw, deps.now()))) {
      return c.redirect(`${OWNER_PATH}/sign-in?next=${encodeURIComponent(SETUP_PAGE_PATH)}`, 303);
    }
    return show(c);
  });

  app.post(`${SETUP_PAGE_PATH}/rules`, pasteLimit, async (c) => {
    const fields = await form(c);
    if (fields === undefined) return failed(c);
    const { writeRules } = deps;
    const pasted = fields.get('text');
    if (writeRules === undefined || pasted === null) return failed(c, 400);
    // The whole file is replaced: only if it is still the one the owner saw.
    const seen = await textInUse();
    const stale = () =>
      show(
        c,
        {
          notice: {
            text: 'Your rule file changed since you opened this page, so nothing was put in use. Your text is in the box, and the file in use now is below it. Compare them before you put yours in use: it replaces the whole file.',
            warn: true,
          },
          pasted,
          showInUse: true,
        },
        409,
      );
    if (fields.get('rules') !== (await fingerprint(seen))) return stale();
    // A file with a problem never replaces the one in use.
    const parsed = parseRuleFile(pasted);
    if (!parsed.ok) return show(c, { problem: parsed.problem, pasted }, 400);
    const file = { read: () => deps.readRulesText?.(), writeRules };
    if ((await replaceRulesInUse(store, file, seen, pasted, parsed.rules, deps.now())) === undefined) return stale();
    return show(c, {
      notice: {
        text: 'Your rule file is in use.',
        warn: false,
        next: 'Next, connect each bot that is new: make it a key below, or let it sign in with your passkey.',
      },
    });
  });

  app.post(`${SETUP_PAGE_PATH}/name`, limit, async (c) => {
    const fields = await form(c);
    if (fields === undefined) return failed(c);
    const { writeRules } = deps;
    const given = fields.get('name');
    const text = await textInUse();
    const bot = await listedBot(fields.get('bot') ?? '', text);
    if (writeRules === undefined || given === null || text === undefined || bot === undefined) return failed(c, 400);
    const warn = (words: string, status: 400 | 409) =>
      show(c, { notice: { text: words, warn: true }, typed: { bot: bot.id, name: given } }, status);
    // Only in the file the owner saw, as with a pasted one.
    const stale = () =>
      warn('Your rule file changed since you opened this page, so no name was changed. Look at it, then try again.', 409);
    if (fields.get('rules') !== (await fingerprint(text))) return stale();
    const name = typedName(given);
    const renamed = renameBot(text, bot.id, name);
    if (!renamed.ok) {
      if (renamed.reason === 'refused') return warn(`The name of ${bot.id} was not changed. ${renamed.message}`, 400);
      const same = name === undefined ? `${bot.id} has no name.` : `${bot.id} has that name already.`;
      return show(c, { notice: { text: same, warn: false } });
    }
    const file = { read: () => deps.readRulesText?.(), writeRules };
    if ((await replaceRulesInUse(store, file, text, renamed.text, renamed.rules, deps.now())) === undefined) return stale();
    const done = name === undefined ? `${bot.id} has no name now.` : `${bot.id} is now shown with the name "${name}".`;
    return show(c, { notice: { text: `${done} Its id, its key and your rules are as they were.`, warn: false } });
  });

  app.post(`${SETUP_PAGE_PATH}/key`, limit, async (c) => {
    const fields = await form(c);
    if (fields === undefined) return failed(c);
    const id = fields.get('bot') ?? '';
    const text = await textInUse();
    const parsed = text === undefined ? undefined : parseRuleFile(text);
    const bot =
      parsed?.ok === true && isBotId(id) ? botsInRuleFile(parsed.rules).find((each) => each.id === id) : undefined;
    if (bot === undefined) return failed(c, 400);
    // A new key ends the old one: only when the owner said so.
    if ((await hasKey(store, bot.id, deps.now().getTime())) && fields.get('replace') !== 'yes') {
      return show(
        c,
        { notice: { text: `${withName(bot.id, bot.name)} has a key. Tick that the old key stops working to make a new one.`, warn: true } },
        400,
      );
    }
    const key = await registerBot(store, bot);
    return html(c, keyPage(withName(bot.id, bot.name), key, new URL(c.req.url).origin));
  });

  const keeper = deps.doorbells?.keeper;
  if (keeper !== undefined) {
    const fromComputer = deps.doorbells?.fromComputer ?? new Set<BotId>();

    app.post(`${SETUP_PAGE_PATH}/doorbell`, limit, async (c) => {
      const fields = await form(c);
      if (fields === undefined) return failed(c);
      const bot = await listedBot(fields.get('bot') ?? '');
      if (bot === undefined) return failed(c, 400);
      const warn = (text: string) => show(c, { notice: { text, warn: true } }, 400);
      if (fromComputer.has(bot.id))
        return warn(`The doorbell of ${withName(bot.id, bot.name)} is set from the computer, so it is changed there.`);
      const before = await keeper.shown(bot.id);
      // A new doorbell ends the old one: only when the owner said so.
      if (before !== undefined && fields.get('replace') !== 'yes') {
        return warn(`${withName(bot.id, bot.name)} has a doorbell. Tick that the old one stops ringing to replace it.`);
      }
      const url = (fields.get('url') ?? '').trim();
      if (!isDoorbellUrl(url)) {
        return warn('That address cannot get rings: it must start with https:// and lead to a public address.');
      }
      const key = fields.get('key') ?? '';
      if (key.length === 0 || key.length > MAX_KEY_LENGTH) return warn('The webhook needs its key.');
      await keeper.keep(bot.id, { url, key });
      await store.appendLog({
        type: 'doorbell',
        at: deps.now().toISOString(),
        bot: bot.id,
        change: before === undefined ? 'set' : 'replaced',
      });
      return show(c, { notice: { text: `The doorbell of ${withName(bot.id, bot.name)} is set.`, warn: false } });
    });

    app.post(`${SETUP_PAGE_PATH}/doorbell/remove`, limit, async (c) => {
      const fields = await form(c);
      if (fields === undefined) return failed(c);
      const bot = await listedBot(fields.get('bot') ?? '');
      if (bot === undefined || fromComputer.has(bot.id) || (await keeper.shown(bot.id)) === undefined) {
        return failed(c, 400);
      }
      if (fields.get('remove') !== 'yes') {
        return show(c, { notice: { text: 'Tick that the doorbell stops ringing to remove it.', warn: true } }, 400);
      }
      await keeper.remove(bot.id);
      await store.appendLog({ type: 'doorbell', at: deps.now().toISOString(), bot: bot.id, change: 'removed' });
      return show(c, { notice: { text: `The doorbell of ${withName(bot.id, bot.name)} is removed.`, warn: false } });
    });
  }

  const { telegram } = deps;
  if (telegram !== undefined) {
    const unreachable = 'Telegram did not answer, or does not know your hub’s bot token. Try again in a minute.';

    app.post(`${SETUP_PAGE_PATH}/telegram/start`, limit, async (c) => {
      if ((await form(c)) === undefined) return failed(c);
      const started = await startPairing(telegram);
      if (!started.ok) return show(c, { notice: { text: unreachable, warn: true } }, 502);
      return show(c, { link: started.url });
    });

    app.post(`${SETUP_PAGE_PATH}/telegram/finish`, limit, async (c) => {
      const fields = await form(c);
      if (fields === undefined) return failed(c);
      const finished = await finishPairing(telegram, new URL(c.req.url).origin);
      if (finished.ok) {
        return show(c, { notice: { text: 'Telegram is paired. Your bobo bot said hello there.', warn: false } });
      }
      if (finished.error === 'telegram_unreachable') {
        return show(c, { notice: { text: unreachable, warn: true } }, 502);
      }
      if (finished.error === 'no_code') {
        return show(
          c,
          { notice: { text: 'That pairing link ran out or was used. Tap Pair Telegram for a new one.', warn: true } },
          409,
        );
      }
      // Not pressed yet: the same link again, if it is one the hub could have made.
      const link = fields.get('link') ?? '';
      return show(
        c,
        {
          notice: { text: 'Your bobo bot has not had Start from you yet.', warn: true },
          ...(PAIRING_LINK.test(link) ? { link } : {}),
        },
        409,
      );
    });

    app.post(`${SETUP_PAGE_PATH}/telegram/stop`, limit, async (c) => {
      const fields = await form(c);
      if (fields === undefined) return failed(c);
      if (fields.get('stop') !== 'yes') {
        return show(c, { notice: { text: 'Tick that notices stop to stop them.', warn: true } }, 400);
      }
      await forgetOwnerChat(store);
      return show(c, { notice: { text: 'Notices on Telegram are off.', warn: false } });
    });
  }

  return app;
}
