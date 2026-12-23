// The page where the owner connects a bot that signs in with OAuth: which
// app asks, where it sends the owner back to, and which of the owner's bots
// it is. Laid out for a phone first, with the approval page's style sheet,
// and with no script: one form, a choice of bot, and two buttons.
//
// Everything about the app (its name, its domain, where it sends the owner
// back to) comes from the app itself, and is escaped where it is placed.

import { PRODUCT_NAME } from './brand';
import { withName } from '../policy';
import { escapeHtml, PAGE_STYLE, PAGE_STYLE_HASH, showHidden } from './approval-page';

/** The longest app name shown, in characters. Past it, the name is cut. */
export const MAX_NAME_SHOWN = 80;

/**
 * An app's name as the page shows it: hidden characters written out, so
 * nothing hides in it or turns it around, and cut if it is very long.
 */
export function shownName(name: string): string {
  // By what a reader sees as one character, so no emoji is cut in half.
  const characters = Array.from(new Intl.Segmenter().segment(showHidden(name).text), (part) => part.segment);
  return characters.length > MAX_NAME_SHOWN
    ? `${characters.slice(0, MAX_NAME_SHOWN).join('')}…`
    : characters.join('');
}

/** One of the owner's bots, as the page offers it. */
export interface BotChoice {
  id: string;
  /** What the owner calls it, shown after the id. */
  name?: string;
  /** Someone was shown a key for this bot, and may still hold it. */
  hasKey: boolean;
  /** How many apps are connected as this bot already, up to the count the hub makes. */
  apps: number;
}

/** What the owner already gave this bot to, in a sentence, or nothing. */
function alreadyHas(bot: BotChoice, most: number): string {
  const apps =
    bot.apps === 0 ? '' : bot.apps >= most ? `${String(most)} or more apps` : bot.apps === 1 ? 'another app' : `${String(bot.apps)} other apps`;
  const parts = [bot.hasKey ? 'a key' : '', apps].filter((part) => part !== '');
  return parts.length === 0 ? '' : ` Already connected: ${parts.join(' and ')}.`;
}

/** What the page says about the app that asks. */
export interface ConnectFacts {
  /** The app's name. Its own claim, unless `clientDomain` is set. */
  clientName: string;
  /** The domain that published the app's details, for an app known by a URL. Checked by the library. */
  clientDomain?: string;
  /** Where the owner is sent back to, and the app's access with them. */
  redirectHost: string;
  /** Where the owner is sent back to, in full. */
  redirectUri: string;
  /** The owner is sent back to a program on this device. */
  redirectIsLoopback: boolean;
}

/**
 * The headers of the connect pages. No script, image or frame; only the
 * page's own style sheet. The form may post to the hub, and the answer to it
 * may send the browser on to `redirectUri` and nowhere else. The address of
 * the page is not passed to any other site.
 */
export function connectPageHeaders(redirectUri?: string): Record<string, string> {
  let back = '';
  if (redirectUri !== undefined) {
    try {
      const url = new URL(redirectUri);
      if (url.protocol === 'https:' || url.protocol === 'http:') back = ` ${url.origin}`;
    } catch {
      back = '';
    }
  }
  return {
    'cache-control': 'no-store',
    'content-security-policy': `default-src 'none'; style-src 'sha256-${PAGE_STYLE_HASH}'; form-action 'self'${back}; base-uri 'none'; frame-ancestors 'none'`,
    // Not `no-referrer`: with it, a browser sends `Origin: null` with the
    // form, and the hub could not tell its own page from any other.
    'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'x-robots-tag': 'noindex',
    'content-type': 'text/html; charset=utf-8',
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

export function connectPage(
  facts: ConnectFacts,
  form: { action: string; handle: string },
  bots: readonly BotChoice[],
  /** The most apps the hub counts for one bot. */
  most: number,
): string {
  const checked =
    facts.clientDomain === undefined
      ? `<dd>No. The app gave this name itself, and ${PRODUCT_NAME} cannot check it.</dd>`
      : `<dd>Published by <strong>${escapeHtml(facts.clientDomain)}</strong>.</dd>`;
  const loopback = facts.redirectIsLoopback
    ? `<p class="warn">This sends you back to a program on this device. Any program on it could be the one listening.</p>\n`
    : '';
  const choice =
    bots.length === 0
      ? `<p>Your hub has no bots yet. Add them in your rule file, then connect again.</p>\n`
      : `<fieldset>
<legend>Which of your bots is it?</legend>
${bots
  .map((bot) => {
    const id = escapeHtml(bot.id);
    return `<label><input type="radio" name="bot" value="${id}" required> <strong>${escapeHtml(withName(bot.id, bot.name))}</strong>: this app will read ${id}'s messages and send as ${id}.${escapeHtml(alreadyHas(bot, most))}</label>`;
  })
  .join('\n')}
</fieldset>
<div class="allow"><button type="submit" name="decision" value="connect">Connect</button></div>
`;
  return page(
    `${PRODUCT_NAME}: connect a bot`,
    `<h1>Connect a bot?</h1>
<p>An app asks to connect to your hub as one of your bots. Connect it only if you just asked a bot to add ${PRODUCT_NAME}.</p>
<p>The app becomes the bot you pick. It reads that bot's messages and sends as that bot, under your rules, until you disconnect it. ${PRODUCT_NAME} writes it in the log.</p>
<dl>
<dt>App</dt><dd>${escapeHtml(shownName(facts.clientName))}</dd>
<dt>Name checked</dt>${checked}
<dt>Sends you back to</dt><dd>${escapeHtml(facts.redirectHost)}</dd>
</dl>
${loopback}<form method="post" action="${escapeHtml(form.action)}">
<input type="hidden" name="handle" value="${escapeHtml(form.handle)}">
${choice}<p><button type="submit" name="decision" value="refuse" formnovalidate>Refuse</button></p>
</form>`,
  );
}

/** One page for every request to connect that cannot go on, whatever the reason. */
export function connectFailedPage(): string {
  return page(
    `${PRODUCT_NAME}: this did not work`,
    `<h1>This did not work</h1>
<p>Nothing was connected. Go back to the bot and connect it again.</p>`,
  );
}
