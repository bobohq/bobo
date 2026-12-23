// The two pages an approval link leads to: the question, and what became of
// it. Server-rendered, with no script. Most owners open a link on a phone, so
// a page is laid out for a narrow screen first: one column, text that wraps,
// and the two answers as two large buttons, each a form of its own. The one
// small style sheet uses the system's fonts and colours: the dashboard will
// bring the design.
//
// Everything a bot wrote or named is escaped where it is placed in a page.
// The message text is also shown with every character that is invisible or
// changes the direction of text written out by its code, so that what the
// owner reads is what the receiver gets and nothing hides in it.

import type { LogReason, StoredMessage } from '../store';
import { PRODUCT_NAME } from './brand';
import { called, isBotId, type BotNames } from './names';

/**
 * The page's one style sheet, placed in the page itself. No colour is named:
 * `Canvas` and `CanvasText` are the browser's own, in light and in dark.
 */
export const PAGE_STYLE = `body{margin:0;font:16px/1.5 system-ui,sans-serif}
main{max-width:34rem;margin:0 auto;padding:1rem}
h1{font-size:1.375rem;line-height:1.25;margin:.5rem 0 1rem}
h2{font-size:1rem;margin:1.5rem 0 .5rem}
dl{display:grid;grid-template-columns:auto 1fr;gap:.25rem 1rem;margin:0}
dt{font-weight:600}
dd{margin:0;overflow-wrap:anywhere}
ul{margin:0;padding-left:1.25rem}
pre{margin:0;padding:.75rem;border:1px solid;border-radius:.5rem;font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}
form{margin:1rem 0 0}
form:first-of-type{margin-top:2rem}
button{display:block;width:100%;min-height:3.5rem;border:2px solid CanvasText;border-radius:.5rem;font:inherit;font-size:1.125rem;font-weight:600;background:Canvas;color:CanvasText}
.allow button{background:CanvasText;color:Canvas}
fieldset{margin:1.5rem 0 1rem;padding:0;border:0}
legend{font-weight:600;margin-bottom:.25rem}
label{display:flex;align-items:center;gap:.75rem;min-height:3rem;margin:.5rem 0;padding:0 .75rem;border:1px solid;border-radius:.5rem;overflow-wrap:anywhere}
input[type=radio],input[type=checkbox]{flex:none;width:1.25rem;height:1.25rem;margin:0}
.warn{font-weight:600}
input[type=text],input[type=password],input[type=url],textarea,select{display:block;width:100%;box-sizing:border-box;min-height:3rem;margin:.25rem 0 1rem;padding:.5rem;font:inherit}
details{margin:1.5rem 0}
textarea.code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.875rem}
textarea.code{white-space:pre;overflow-x:auto;overflow-wrap:normal}
`;

/**
 * SHA-256 of `PAGE_STYLE`, in base64. The content policy lets this one style
 * sheet through by its hash and no other, so a change to the style sheet needs
 * the new hash here: `test/hub-approvals.test.ts` works it out and compares.
 */
export const PAGE_STYLE_HASH = 'Zv0LJKaBLA7OMQnNv9Kw3fFou7+x6KhNRWtIBBex4jM=';

/**
 * Sent with every answer of the approval routes. No script, image or frame
 * can load, and no style but the page's own sheet. A form can post only to
 * the hub itself, the page cannot be framed, nothing is cached and no address
 * is passed on to another site.
 */
export const PAGE_HEADERS: Record<string, string> = {
  'cache-control': 'no-store',
  'content-security-policy': `default-src 'none'; style-src 'sha256-${PAGE_STYLE_HASH}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex',
};

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Makes any text safe to place in HTML, between tags or inside a quoted attribute. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? '');
}

/**
 * Control characters other than tab and line breaks, characters that take no
 * room, and the ones that turn the direction of the text around. The joiners
 * that scripts and emoji need (U+200C, U+200D) are left alone.
 */
const HIDDEN: readonly (readonly [number, number])[] = [
  [0x00, 0x08], // control characters, but not tab (09) or the line breaks (0A, 0D)
  [0x0b, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad], // soft hyphen
  [0x61c, 0x61c], // Arabic letter mark
  [0x180e, 0x180e],
  [0x200b, 0x200b], // zero width space
  [0x200e, 0x200f], // left-to-right and right-to-left marks
  [0x2028, 0x202e], // line and paragraph separators, embeddings and overrides
  [0x2060, 0x2069], // word joiner, invisible operators, isolates
  [0xd800, 0xdfff], // half of a surrogate pair
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xe0000, 0xe007f], // tag characters
];

const isHidden = (codePoint: number): boolean =>
  HIDDEN.some(([first, last]) => codePoint >= first && codePoint <= last);

/** The text with every hidden character written out as `[U+202E]`, and whether there was one. */
export function showHidden(text: string): { text: string; found: boolean } {
  let found = false;
  let shown = '';
  // By code point, so a whole emoji stays whole and half of one is caught.
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (isHidden(codePoint)) {
      found = true;
      shown += `[U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}]`;
    } else {
      shown += character;
    }
  }
  return { text: shown, found };
}

const NAME = /^[a-z0-9_]{1,40}$/;

/** What each detector finds, in words. A detector not named here is "data". */
const FOUND: Readonly<Record<string, string>> = {
  card_number: 'a card number',
  bank_account: 'a bank account number',
  api_key: 'an API key',
  one_time_code: 'a one-time code',
  id_number: 'an ID number',
};

const count = (value: unknown): string =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : '';

/**
 * One reason in plain words. The words are the hub's; a detail is placed in
 * them only if it is a number or a plain name. `outcome` is what was decided:
 * when no rule covers a message, the rule file's `unlisted_pair` blocks it or
 * holds it for the owner, and the words say which. A code the hub does not
 * know is shown as itself, if it is a plain name.
 */
export function reasonInWords(reason: LogReason, outcome?: string, names?: BotNames): string {
  const rule = reason['rule'];
  const number = typeof rule === 'number' && Number.isSafeInteger(rule) ? String(rule + 1) : '';
  const detector = reason['detector'];
  const found = typeof detector === 'string' ? FOUND[detector] : undefined;
  const bot = reason['bot'];
  const named = typeof bot === 'string' && NAME.test(bot) ? called(bot, names) : '';
  const botIn = (id: unknown): string => (isBotId(id) ? called(id, names) : 'another bot');
  switch (reason.code) {
    case 'rule':
      return number === '' ? 'A rule of yours covers it.' : `Rule ${number} of your rule file covers it.`;
    case 'no_rule':
      if (outcome === 'block') return 'No rule covers it, and your rule file blocks what no rule covers.';
      if (outcome === 'ask') return 'No rule covers it, and your rule file says to ask you about it.';
      return 'No rule covers it.';
    case 'path_check':
      return 'Together, these two bots read strangers, hold secrets and act outside.';
    case 'passed_on': {
      const source = botIn(reason['source']);
      const what =
        reason['what'] === 'strangers_words'
          ? `What ${source} reads from strangers`
          : reason['what'] === 'private_data'
            ? `Private data of ${source}`
            : `Something risky from ${source}`;
      const through = reason['from'] === reason['source'] ? '' : ` through ${botIn(reason['from'])}`;
      return `${what} can reach ${botIn(reason['to'])}${through} without your OK.`;
    }
    case 'daily_cap':
      return 'The questions that may pass without you today are used up.';
    case 'without_approval':
      return number === ''
        ? 'A rule of yours lets it pass without you, a few times a day.'
        : `Rule ${number} of your rule file lets it pass without you, a few times a day.`;
    case 'redacted':
      return typeof detector === 'string' && NAME.test(detector)
        ? `Part of the text was replaced: [${detector}].`
        : 'Part of the text was replaced.';
    case 'never_leaves': {
      const what = found ?? 'data';
      return named === ''
        ? `It carried ${what}, which your rule file says never leaves the sender.`
        : `It carried ${what}, which your rule file says never leaves ${named}.`;
    }
    case 'answer_shape':
      return number === ''
        ? 'The answer did not fit the shape your rule file allows.'
        : `The answer did not fit the shape rule ${number} of your rule file allows.`;
    case 'unknown_bot':
      return named === '' ? 'It names a bot this hub does not have.' : `This hub has no bot named ${named}.`;
    case 'invalid_topic':
      return 'Its topic is not a plain name.';
    case 'invalid_rules':
      return 'Your rule file could not be read, so nothing goes through.';
    case 'invalid_request':
      return 'The bot sent something that is not a message.';
    case 'too_large': {
      const limit = count(reason['limit']);
      return limit === '' ? 'The text is too long.' : `The text is longer than ${limit} bytes.`;
    }
    case 'rate_limited': {
      const limit = count(reason['limit']);
      const seconds = count(reason['window_seconds']);
      return limit === '' || seconds === ''
        ? 'The bot sent too many in a short time.'
        : `The bot sent more than ${limit} in ${seconds} seconds.`;
    }
    case 'no_such_message':
      return 'It answers a message this bot did not receive.';
    case 'already_replied':
      return 'That message already has a reply.';
    case 'error':
      return 'Something went wrong while it was checked.';
    default:
      return NAME.test(reason.code) ? `Reason: ${reason.code}.` : 'Another reason.';
  }
}

/**
 * All the reasons for one decision, in plain words. They are read together:
 * when the path check counted what other bots can pass on, the two bots do not
 * have all three risk facts by the owner's own answers, so its line says so.
 */
export function reasonsInWords(reasons: readonly LogReason[], outcome?: string, names?: BotNames): string[] {
  const passedOn = reasons.some((reason) => reason.code === 'passed_on');
  return reasons.map((reason) =>
    passedOn && reason.code === 'path_check'
      ? 'With what your other bots can pass on, these two bots read strangers, hold secrets and act outside.'
      : reasonInWords(reason, outcome, names),
  );
}

const htmlPage = (title: string, body: string): string => `<!doctype html>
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

/**
 * The question, with both answers. Each answer is a form of its own with one
 * large button, and each form posts to the link that carries that answer:
 * `actions.allow` and `actions.deny` are the paths of those two links. Allow
 * always comes first, so the buttons are in the same place on every message.
 */
export function askPage(
  message: StoredMessage & { held: NonNullable<StoredMessage['held']> },
  actions: { allow: string; deny: string },
  names?: BotNames,
): string {
  const { text, found } = showHidden(message.text);
  const reasons = reasonsInWords(message.held.reasons, 'ask', names)
    .map((words) => `<li>${escapeHtml(words)}</li>`)
    .join('\n');
  const kind = message.kind === 'reply' ? 'Reply' : 'Message';
  return htmlPage(
    `${PRODUCT_NAME}: a message is waiting`,
    `<h1>Allow or deny this ${message.kind === 'reply' ? 'reply' : 'message'}?</h1>
<dl>
<dt>From</dt><dd>${escapeHtml(called(message.from, names))}</dd>
<dt>To</dt><dd>${escapeHtml(called(message.to, names))}</dd>
<dt>Topic</dt><dd>${escapeHtml(message.topic)}</dd>
<dt>Kind</dt><dd>${kind}</dd>
<dt>Sent</dt><dd>${escapeHtml(message.sent_at)}</dd>
<dt>Waits until</dt><dd>${escapeHtml(message.held.expires_at)}</dd>
</dl>
<h2>Why it waits</h2>
<ul>
${reasons}
</ul>
${message.sender_reads_untrusted ? '<p>The sender reads content that strangers can write.</p>\n' : ''}<h2>The text, as a bot wrote it</h2>
<pre>${escapeHtml(text)}</pre>
${found ? '<p>Characters that cannot be seen are shown by their code, such as [U+202E].</p>\n' : ''}<form class="allow" method="post" action="${escapeHtml(actions.allow)}">
<button type="submit">Allow</button>
</form>
<form class="deny" method="post" action="${escapeHtml(actions.deny)}">
<button type="submit">Deny</button>
</form>`,
  );
}

/** What became of the message, shown once the answer was taken. */
export function answeredPage(message: StoredMessage, answer: 'allow' | 'deny', names?: BotNames): string {
  const from = escapeHtml(called(message.from, names));
  const to = escapeHtml(called(message.to, names));
  return answer === 'allow'
    ? htmlPage(
        `${PRODUCT_NAME}: allowed`,
        `<h1>Allowed</h1>\n<p>The message from ${from} is now in the inbox of ${to}.</p>`,
      )
    : htmlPage(
        `${PRODUCT_NAME}: denied`,
        `<h1>Denied</h1>\n<p>The message from ${from} to ${to} will not be delivered.</p>`,
      );
}
