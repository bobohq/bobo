// The two pages an approval link leads to: the question, and what became of
// it, and the page for a link that cannot be used. No script. Most owners
// open a link on a phone, and the two answers are two large buttons, each a
// form of its own, that look alike: neither is the one to press.
//
// Whoever has the link sees these pages, signed in or not, so they carry the
// mark alone and no way into the hub but its address.
//
// Everything a bot wrote or named is escaped where it is placed in a page.
// The message text is also shown with every character that is invisible or
// changes the direction of text written out by its code, so that what the
// owner reads is what the receiver gets and nothing hides in it.

import type { LogReason, StoredMessage } from '../store';
import { PRODUCT_NAME } from './brand';
import { called, isBotId, type BotNames } from './names';
import { botWords, escapeHtml, page, sign, signal, when, whenLeft } from './page';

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
  const named = isBotId(bot) ? called(bot, names) : '';
  const botIn = (id: unknown): string => (isBotId(id) ? called(id, names) : 'another bot');
  switch (reason.code) {
    case 'rule':
      return number === '' ? 'It matched a rule of yours.' : `It matched rule ${number} of your rule file.`;
    case 'no_rule':
      if (outcome === 'block') return 'No rule covers it, and your rule file blocks what no rule covers.';
      if (outcome === 'ask') return 'No rule covers it, and your rule file says to ask you about it.';
      return 'No rule covers it.';
    case 'path_check':
      return 'Together, these two bots read what strangers write, hold sensitive data and can act outside your hub, so it waits for your yes.';
    case 'passed_on': {
      const source = botIn(reason['source']);
      const what =
        reason['what'] === 'strangers_words'
          ? `What ${source} reads from strangers`
          : reason['what'] === 'private_data'
            ? `Private data of ${source}`
            : `Something risky from ${source}`;
      const through = reason['from'] === reason['source'] ? '' : ` through ${botIn(reason['from'])}`;
      if (reason['if_free'] === true) {
        return `Without holds like this one, ${what.charAt(0).toLowerCase()}${what.slice(1)} could reach ${botIn(reason['to'])}${through}.`;
      }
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
    case 'reply_to_reply':
      return 'It answers a reply, and only a message can be answered. The bot was told to send a new message.';
    case 'already_replied':
      return 'That message already has a reply.';
    case 'duplicate':
      return 'The bot sent the same message again within 5 minutes. It was not delivered twice.';
    case 'too_many_waiting': {
      const limit = count(reason['limit']);
      if (limit !== '' && isBotId(reason['answers_to'])) {
        return `The bot already had ${limit} messages of its own and answers to ${botIn(reason['answers_to'])} waiting for you, the most it may have.`;
      }
      return limit === ''
        ? 'The bot already had too many messages waiting for you.'
        : `The bot already had ${limit} messages waiting for you, the most one bot may have.`;
    }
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
      ? 'With what your other bots can pass on, these two bots read what strangers write, hold sensitive data and can act outside your hub, so it waits for your yes.'
      : reasonInWords(reason, outcome, names),
  );
}

/**
 * What the owner weighs before allowing what the path check holds, and how to
 * have it come up less. The reasons say why it waits; these say what a yes
 * does. Usually the text itself is the thing to look at. Where the receiver has
 * private data, its own or what others can pass on, and the sender can carry a
 * stranger's words, it is those words that are held, and a text with nothing
 * private in it is no reason to allow it. Where the sender can have private data
 * too, both are said.
 *
 * What the two bots can have is kept with `path_check` (`reasonsToKeep` in
 * pipeline.ts). `passed_on` names one bot only, so it is not enough. A message
 * held by an older version of the hub has nothing else.
 */
export function whatToWeigh(reasons: readonly LogReason[], receiver: string, names?: BotNames): string[] {
  if (!reasons.some((reason) => reason.code === 'path_check')) return [];
  const to = called(receiver, names);
  const passedOn = reasons.filter((reason) => reason.code === 'passed_on');
  const data = passedOn.find((reason) => reason['what'] === 'private_data');
  const path = reasons.find((reason) => reason.code === 'path_check');
  const owns = path?.['receiver_data'];
  const acts = path?.['receiver_acts'] === true;
  const lines: string[] = [];
  if (data?.['to'] === receiver) {
    lines.push(
      `${to} may already have that private data, and it can act outside your hub. If you allow this, a stranger may be the one who tells it what to do.`,
    );
  } else if (path?.['sender_strangers'] === true && isBotId(owns)) {
    const has = owns === receiver ? `${to} holds private data` : `${to} may already have private data of ${called(owns, names)}`;
    lines.push(
      `${has}${acts ? ', and it can act outside your hub' : ''}. If you allow this, a stranger may be the one who tells it what to do.`,
    );
  }
  if (lines.length === 0 || isBotId(path?.['sender_data'])) {
    lines.push(`Once you allow it, ${to} has this text and may pass it on. Allow it only if that is fine.`);
  }
  const step = data ?? passedOn[0];
  const [from, reaches] = [step?.['from'], step?.['to']];
  if (isBotId(from) && isBotId(reaches)) {
    const what = step === data ? 'private data does' : "strangers' words do";
    lines.push(
      `If this comes up often, set the rules between ${called(from, names)} and ${called(reaches, names)} to ask. ` +
        `Then ${what} not get to ${called(reaches, names)} that way without you.`,
    );
  }
  return lines;
}

/**
 * The question, with both answers. First who writes to whom and what the bot
 * wrote, so that a phone shows it without a scroll. Then what to take care
 * with, for a reply the question it answers, since a bare yes or number says
 * nothing without it, why it waits and until when. All of it stands above the answers.
 *
 * Each answer is a form of its own with one large button, and each form posts
 * to the link that carries that answer: `actions.allow` and `actions.deny`
 * are the paths of those two links. Allow always comes first, so the buttons
 * are in the same place on every message. The two look alike, so that neither
 * is the one to press without reading.
 */
export function askPage(
  message: StoredMessage & { held: NonNullable<StoredMessage['held']> },
  actions: { allow: string; deny: string },
  /** ISO 8601. Until when this page takes an answer: both links run out then. */
  until: string,
  now: Date,
  /** What the owner calls each bot now. */
  names?: BotNames,
  /** For a reply: the message it answers. A bot wrote it too. */
  question?: StoredMessage,
): string {
  // Which rule it matched says the least about why it waits, so that comes last.
  const sorted = [...message.held.reasons].sort((a, b) => Number(a.code === 'rule') - Number(b.code === 'rule'));
  const reasons = reasonsInWords(sorted, 'ask', names)
    .map((words) => `<li>${escapeHtml(words)}</li>`)
    .join('\n');
  const weigh = whatToWeigh(message.held.reasons, message.to, names)
    .map((words) => `<p>${escapeHtml(words)}</p>\n`)
    .join('');
  return page(
    `${PRODUCT_NAME}: a message is waiting`,
    `<h1>Allow or deny this ${message.kind === 'reply' ? 'reply' : 'message'}?</h1>
<div class="panel">
<div class="route">
<dl>
<div><dt>From</dt><dd>${escapeHtml(called(message.from, names))}</dd></div>
<div><dt>To</dt><dd>${escapeHtml(called(message.to, names))}</dd></div>
</dl>
${signal('ask')}
</div>
<dl class="facts">
<div><dt>Topic</dt><dd>${escapeHtml(message.topic)}</dd></div>
</dl>
</div>
<h2>The text, as a bot wrote it</h2>
${botWords(message.text)}${
  message.sender_reads_untrusted
    ? '<p class="warn">The sender reads content that strangers can write, so a stranger may be behind these words.</p>\n'
    : ''
}${question === undefined ? '' : `<h2>The question it answers</h2>\n${botWords(question.text)}`}<h2>Why it waits</h2>
<ul>
${reasons}
</ul>
${weigh}<p class="hint">Sent ${when(message.sent_at)}. This page takes your answer until ${whenLeft(until, now)}. The message itself waits until ${when(message.held.expires_at)}.</p>
<div class="answers">
<form class="allow" method="post" action="${escapeHtml(actions.allow)}">
<button type="submit">Allow</button>
</form>
<form class="deny" method="post" action="${escapeHtml(actions.deny)}">
<button type="submit">Deny</button>
</form>
</div>`,
  );
}

/**
 * The way back to what still waits. The address is the same on every hub, and
 * it asks for the passkey first, so these pages never say how much waits.
 */
const ON = '<p><a class="button" href="/owner">See what else waits</a></p>';

/** What became of the message, shown once the answer was taken. */
export function answeredPage(message: StoredMessage, answer: 'allow' | 'deny', names?: BotNames): string {
  const from = escapeHtml(called(message.from, names));
  const to = escapeHtml(called(message.to, names));
  const [title, body] =
    answer === 'allow'
      ? ['allowed', `${sign('allow')}\n<h1>Allowed</h1>\n<p>The message from ${from} is now in the inbox of ${to}.</p>`]
      : ['denied', `${sign('block')}\n<h1>Denied</h1>\n<p>The message from ${from} to ${to} will not be delivered.</p>`];
  return page(`${PRODUCT_NAME}: ${title}`, `${body}\n<p>You can close this page.</p>\n${ON}`);
}

/**
 * The one page for every link that cannot be used. It must not say which of
 * the reasons it is: see `refusedLink` in approvals.ts.
 */
export function refusedLinkPage(): string {
  return page(
    `${PRODUCT_NAME}: this link cannot be used`,
    `<h1>This link cannot be used</h1>
<p>A link works once, and only for a short time. This one may have been used already, or its time may have run out.</p>
<p>If the message still waits, you can answer it on your hub.</p>
<p><a class="button main" href="/owner">See what waits for you</a></p>
<p>Already answered? <a href="/owner/log">See what happened to it</a>.</p>`,
  );
}

/** Something failed after the link was accepted. */
export function failedAnswerPage(): string {
  return page(
    `${PRODUCT_NAME}: something went wrong`,
    `<h1>Something went wrong</h1>
<p>Nothing was delivered. Try again in a minute, from this link or from your hub.</p>
<p><a class="button" href="/owner">See what waits for you</a></p>`,
  );
}
