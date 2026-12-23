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
import { escapeHtml, PAGE_HEADERS, PAGE_STYLE, showHidden } from './approval-page';
import { nameForm, renameBot, typedName } from './bot-names';
import { isDoorbellUrl, MAX_KEY_LENGTH, MAX_URL_LENGTH, RING_HINT } from './doorbell';
import type { DoorbellKeeper } from './doorbell-keep';
import { hasKey, registerBot } from './keys';
import { isBotId } from './names';
import { isOwner, OWNER_PATH } from './owner';
import { botsInRuleFile, replaceRulesInUse } from './registration';
import { MAX_RULE_FILE_BYTES, parseRuleFile, type RuleFileProblem } from './rules';
import { RULES_PAGE_PATH } from './rules-page';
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

/** The approval pages' headers, except that a form sent from these pages names its origin. */
const HEADERS: Record<string, string> = {
  ...PAGE_HEADERS,
  'referrer-policy': 'same-origin',
  'content-type': 'text/html; charset=utf-8',
};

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

/** What the setup page shows. */
export interface SetupView {
  /** The hub's own origin, for the address the bots connect to. */
  origin: string;
  /** The bots of the rule file in use, the name of each that has one, and whether it has a key someone was shown. */
  bots: { id: string; name?: string; hasKey: boolean; typed?: string }[];
  /** The text in the box: the file in use, or what the owner pasted and was not put in use. */
  text: string;
  /** A fingerprint of the file in use when the page was made. */
  fingerprint: string;
  canWrite: boolean;
  /** One sentence of the hub's at the top: what just happened. */
  notice?: { text: string; warn: boolean };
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

/** The fields of a doorbell, and the button. */
const doorbellForm = (
  bot: string,
  replace: boolean,
): string => `<form method="post" action="${SETUP_PAGE_PATH}/doorbell">
<input type="hidden" name="bot" value="${escapeHtml(bot)}">
<p>Its webhook address</p>
<input type="url" name="url" required maxlength="${String(MAX_URL_LENGTH)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Webhook address of ${escapeHtml(bot)}">
<p>The webhook's key</p>
<input type="password" name="key" required maxlength="${String(MAX_KEY_LENGTH)}" autocomplete="off" aria-label="Webhook key of ${escapeHtml(bot)}">
${
  replace
    ? `<label><input type="checkbox" name="replace" value="yes" required> The old doorbell stops ringing</label>
<button type="submit">Replace doorbell</button>`
    : '<button type="submit">Set doorbell</button>'
}
</form>`;

/** The doorbells part of the page. A key is never shown, not even in part. */
function doorbellPart(doorbells: SetupView['doorbells'], bots: SetupView['bots']): string {
  if (doorbells === undefined || bots.length === 0) return '';
  const intro =
    '<p>A doorbell wakes a bot that runs only when something starts it. When a message reaches the bot, your hub calls its webhook. The call says only that there is mail.</p>';
  const each = bots.map(({ id, name }) => {
    const state = doorbells.bots[id];
    const head = `<h3>${escapeHtml(withName(id, name))}</h3>\n`;
    if (state === 'computer') return `${head}<p>Set from the computer, so it is changed there.</p>`;
    if (!doorbells.on) return '';
    if (state === undefined) return `${head}<p>No doorbell.</p>\n${doorbellForm(id, false)}`;
    const now = state.opens
      ? `<p>Rings a webhook at ${escapeHtml(state.host)}. A key is set.</p>`
      : '<p class="warn">Cannot ring: its key no longer opens, as when your hub’s approval secret changed. Set it again.</p>';
    return `${head}${now}
${doorbellForm(id, true)}
<form method="post" action="${SETUP_PAGE_PATH}/doorbell/remove">
<input type="hidden" name="bot" value="${escapeHtml(id)}">
<label><input type="checkbox" name="remove" value="yes" required> The doorbell stops ringing</label>
<button type="submit">Remove doorbell</button>
</form>`;
  });
  // Some webhooks pass on only the owner's own words, not what a ring says.
  const off = doorbells.on
    ? `<p>If the webhook wants words of its own, paste these:</p>\n<pre>${escapeHtml(RING_HINT)}</pre>\n`
    : '<p>Doorbells cannot be set on this page: your hub has no approval secret to seal their keys with.</p>\n';
  return `<h2>Doorbells</h2>\n${intro}\n${off}${each.filter((part) => part !== '').join('\n')}\n`;
}

/** The Telegram part of the page: off, on, or half way through pairing. */
function telegramPart(telegram: SetupView['telegram']): string {
  if (telegram === undefined) {
    return `<p>Off. Your hub has no Telegram bot token, so it cannot tell you when a message waits for you. Getting started says how to give it one.</p>`;
  }
  if (telegram.link !== undefined) {
    return `<p>Open this link on the phone that has Telegram, and press <strong>Start</strong> there. Then come back and tap <strong>Done</strong>. The link works for 15 minutes.</p>
<p><a href="${escapeHtml(telegram.link)}">Open Telegram</a></p>
<form method="post" action="${SETUP_PAGE_PATH}/telegram/finish">
<input type="hidden" name="link" value="${escapeHtml(telegram.link)}">
<button type="submit" class="allow">Done</button>
</form>`;
  }
  if (telegram.paired) {
    return `<p>On. Your hub tells you on Telegram when a message waits for you. A notice never says what the message says.</p>
<form method="post" action="${SETUP_PAGE_PATH}/telegram/stop">
<label><input type="checkbox" name="stop" value="yes" required> No notices until I pair again</label>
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
  const file = showHidden(inUse);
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
  const hidden = file.found ? '<p>Characters that cannot be seen are shown by their code, such as [U+202E].</p>\n' : '';
  return `${what}<details open>
<summary>Your rule file now</summary>
${hidden}<pre>${escapeHtml(file.text)}</pre>
</details>`;
}

export function setupPage(view: SetupView): string {
  const bots =
    view.bots.length === 0
      ? '<p>Your rule file lists no bots yet. Paste one below.</p>'
      : view.bots
          .map(
            (bot) => `<form method="post" action="${SETUP_PAGE_PATH}/key">
<h3>${escapeHtml(withName(bot.id, bot.name))}</h3>
<p>${bot.hasKey ? 'Has a key.' : 'No key yet. A bot that signs in with your passkey needs none.'}</p>
<input type="hidden" name="bot" value="${escapeHtml(bot.id)}">
${
  bot.hasKey
    ? `<label><input type="checkbox" name="replace" value="yes" required> The old key stops working</label>
<button type="submit">Make a new key</button>`
    : '<button type="submit">Make a key</button>'
}
</form>${view.canWrite ? `\n${nameForm(`${SETUP_PAGE_PATH}/name`, bot, view.fingerprint)}` : ''}`,
          )
          .join('\n');
  const problem =
    view.problem === undefined
      ? ''
      : `<p class="warn">Not put in use: ${escapeHtml(view.problem.message)}${
          view.problem.line === undefined ? '' : ` (line ${String(view.problem.line)})`
        }.</p>\n`;
  const rules = view.canWrite
    ? `<form method="post" action="${SETUP_PAGE_PATH}/rules">
${problem}<textarea name="text" class="code" wrap="off" rows="16" maxlength="${String(MAX_RULE_FILE_BYTES)}" autocapitalize="off" spellcheck="false" aria-label="Rule file">${escapeHtml(view.text)}</textarea>
<input type="hidden" name="rules" value="${escapeHtml(view.fingerprint)}">
<button type="submit" class="allow">Put in use</button>
</form>${
        view.inUse === undefined
          ? ''
          : `
${changedSince(view.inUse, view.changes)}`
      }`
    : `<p>This hub reads its rule file from its own disk, so it is changed there, not here.</p>
<pre>${escapeHtml(view.text)}</pre>`;
  return page(
    `${PRODUCT_NAME}: your hub`,
    `<h1>Your hub</h1>
${view.notice === undefined ? '' : `<p${view.notice.warn ? ' class="warn"' : ''}>${escapeHtml(view.notice.text)}</p>\n`}<h2>The address for your bots</h2>
<pre>${escapeHtml(`${view.origin}/mcp`)}</pre>
<p>Add it to a bot as a custom connector and sign in with your passkey, or give the bot a key from below.</p>
<h2>Your bots</h2>
${bots}
${doorbellPart(view.doorbells, view.bots)}<h2>Notices on Telegram</h2>
${telegramPart(view.telegram)}
<p><a href="${OWNER_PATH}/log">What happened</a> · <a href="${RULES_PAGE_PATH}">Rules a bot suggested</a></p>
<h2>Your rule file</h2>
${rules}`,
  );
}

/** The one time a key is shown. */
export function keyPage(bot: string, key: string, origin: string): string {
  return page(
    `${PRODUCT_NAME}: a key for ${bot}`,
    `<h1>A key for ${escapeHtml(bot)}</h1>
<p class="warn">Copy it now. ${PRODUCT_NAME} keeps only a fingerprint of it, so it is never shown again.</p>
<pre>${escapeHtml(key)}</pre>
<p>Give it to ${escapeHtml(bot)} with the address <code>${escapeHtml(`${origin}/mcp`)}</code>, as the header <code>Authorization: Bearer</code> and the key.</p>
<p><a href="${SETUP_PAGE_PATH}">Back to your hub</a></p>`,
  );
}

/** One refusal for a form this page did not send, or from someone not signed in. */
export function setupFailedPage(): string {
  return page(
    `${PRODUCT_NAME}: that did not work`,
    `<h1>That did not work</h1>
<p>Sign in and open <a href="${SETUP_PAGE_PATH}">your hub's page</a> again.</p>`,
  );
}

export function ownerSetupRoutes(deps: OwnerSetupDeps): Hono {
  const { store } = deps;
  const app = new Hono();
  const html = (c: Context, body: string, status: 200 | 400 | 403 | 409 | 413 | 502 = 200) =>
    c.body(body, status, HEADERS);
  const failed = (c: Context, status: 400 | 403 = 403) => html(c, setupFailedPage(), status);

  const textInUse = async (): Promise<string | undefined> => (await deps.readRulesText?.()) ?? undefined;
  const fingerprint = async (text: string | undefined): Promise<string> =>
    sha256Hex(text === undefined ? 'none' : `text:${text}`);

  /** The bots the rule file in use lists, with whether each has a key. */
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
      })),
    );
  };

  /** What the page may show of each listed bot's doorbell. */
  const doorbellsNow = async (bots: { id: string }[]): Promise<NonNullable<SetupView['doorbells']>> => {
    const { fromComputer, keeper } = deps.doorbells ?? { fromComputer: new Set<BotId>() };
    const shown: NonNullable<SetupView['doorbells']>['bots'] = {};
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
    return show(c, { notice: { text: 'Your rule file is in use.', warn: false } });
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
