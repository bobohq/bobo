// The owner's page for rules a bot suggested: what would change, in the
// hub's own sentences; the bot's note, as the bot's words; a box to try a
// message under the rules now and under the suggestion; and the answer. No
// script.

import { PRODUCT_NAME } from './brand';
import { reasonInWords } from './approval-page';
import { called, type BotNames } from './names';
import { botWords, escapeHtml, foldedFile, page, sign, when, whenLeft } from './page';
import type { Proposal } from './proposals';
import type { Decision } from '../policy';

/** Where the page lives, under the owner's pages. */
export const RULES_PAGE_PATH = '/owner/rules';

/** What the owner asked to try, and what each set of rules decides. */
export interface Tried {
  from: string;
  to: string;
  topic: string;
  text: string;
  now: Decision;
  suggested: Decision;
}

export interface RulesPageView {
  proposal: Proposal;
  /** When the page is made. */
  at: Date;
  /** The hub's sentences. `undefined` when the suggested file can no longer be read. */
  changes: { added: string[]; removed: string[]; widens: boolean; warnings?: string[] } | undefined;
  /** The bots of both files, to try a message between. */
  bots: string[];
  /** What the owner calls each bot now. A name the suggestion brings shows only among its changes. */
  names?: BotNames;
  tried?: Tried;
  /** Accepting needs a way to write the rule file. Without one, only rejecting is offered. */
  canAccept: boolean;
  /** The fingerprint of the rules in use that the page was made with. Accepting sends it back. */
  rulesInUse: string;
  /** The owner answered a page made before the rules in use changed. */
  changedSinceShown?: boolean;
}

const OUTCOME: Record<Decision['outcome'], string> = {
  allow: 'It goes through',
  ask: 'It waits for you',
  block: 'It is blocked',
};

const list = (items: string[]): string => `<ul>\n${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('\n')}\n</ul>`;

const decided = (label: string, decision: Decision, names?: BotNames): string =>
  `<div class="card">
${sign(decision.outcome)}
<dl><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(OUTCOME[decision.outcome])}.${
    decision.reasons.length === 0 ? '' : ` ${escapeHtml(decision.reasons.map((reason) => reasonInWords(reason, decision.outcome, names)).join(' '))}`
  }</dd></dl>
</div>`;

const options = (bots: string[], picked: string | undefined, names?: BotNames): string =>
  bots
    .map((bot) => {
      const value = names?.has(bot) === true ? ` value="${escapeHtml(bot)}"` : '';
      return `<option${value}${bot === picked ? ' selected' : ''}>${escapeHtml(called(bot, names))}</option>`;
    })
    .join('');

export function rulesPage(view: RulesPageView): string {
  const { proposal, changes, tried, names } = view;
  const from = escapeHtml(called(proposal.from, names));
  const what =
    changes === undefined
      ? '<p class="warn">The suggested file can no longer be read. Reject it.</p>\n'
      : changes.added.length === 0 && changes.removed.length === 0
        ? '<p>Nothing would change: your rules already say this.</p>\n'
        : `${changes.widens ? '<p class="warn">This lets more through than your rules do now.</p>\n' : ''}${(changes.warnings ?? []).map((text) => `<p class="warn">${escapeHtml(text)}</p>\n`).join('')}${
            changes.added.length === 0 ? '' : `<h2>It adds</h2>\n${list(changes.added)}\n`
          }${changes.removed.length === 0 ? '' : `<h2>It removes</h2>\n${list(changes.removed)}\n`}`;
  const result =
    tried === undefined
      ? ''
      : `<h3>What happens to it</h3>
<div class="tried">
${decided('Your rules now', tried.now, names)}
${decided('The suggestion', tried.suggested, names).replaceAll('your rule file', 'the suggested file')}
</div>
`;
  const accept = view.canAccept
    ? `<form method="post" action="${RULES_PAGE_PATH}/answer">
<input type="hidden" name="id" value="${escapeHtml(proposal.id)}">
<input type="hidden" name="rules" value="${escapeHtml(view.rulesInUse)}">
<button type="submit" name="decision" value="accept">Put these rules in use</button>
</form>
`
    : `<p>This hub cannot put rules in use from this page.</p>\n`;
  return page(
    `${PRODUCT_NAME}: new rules suggested`,
    `<h1>${from} suggests new rules</h1>
${
      view.changedSinceShown === true
        ? '<p class="warn">Your rules changed since you opened this page, so nothing was put in use. Here is the suggestion again, against your rules now.</p>\n'
        : ''
    }<p>Nothing changes until you put them in use. The sentences below are ${PRODUCT_NAME}'s, worked out from your rules and the suggested file.</p>
<dl class="card facts">
<div><dt>From</dt><dd>${from}</dd></div>
<div><dt>Suggested</dt><dd>${when(proposal.at)}</dd></div>
<div><dt>Waits until</dt><dd>${whenLeft(proposal.expires_at, view.at)}</dd></div>
</dl>
${what}${
      proposal.note === undefined ? '' : `<h2>Why, in ${from}'s words</h2>\n${botWords(proposal.note)}`
    }${foldedFile('The whole suggested file', proposal.text)}
<div class="answers">
${accept}<form method="post" action="${RULES_PAGE_PATH}/answer">
<input type="hidden" name="id" value="${escapeHtml(proposal.id)}">
<button type="submit" name="decision" value="reject">Reject</button>
</form>
</div>
<section id="try">
<h2>Try a message</h2>
<p>See what your rules now and the suggestion would do with a message. Nothing is sent.</p>
${result}<form method="post" action="${RULES_PAGE_PATH}/try#try">
<label for="from">From</label><select id="from" name="from">${options(view.bots, tried?.from, names)}</select>
<label for="to">To</label><select id="to" name="to">${options(view.bots, tried?.to ?? view.bots[1], names)}</select>
<label for="topic">Topic</label><input type="text" id="topic" name="topic" required maxlength="64" value="${escapeHtml(tried?.topic ?? '')}">
<label for="text">Text</label><textarea id="text" name="text" rows="3" maxlength="2000">${escapeHtml(tried?.text ?? '')}</textarea>
<button type="submit">Try it</button>
</form>
</section>`,
    { owner: RULES_PAGE_PATH },
  );
}

/** The way back to the owner's bots. */
const BACK = '<p><a class="button" href="/owner/setup">Back to your hub</a></p>';

/** No suggestion waits. */
export function noRulesPage(): string {
  return page(
    `${PRODUCT_NAME}: no suggestion`,
    `<h1>No suggestion waits</h1>
<p>When one of your bots suggests new rules, they show here. Nothing changes until you put them in use.</p>
${BACK}`,
    { owner: RULES_PAGE_PATH },
  );
}

/** What became of the suggestion. */
export function rulesAnsweredPage(answer: 'accept' | 'reject', from: string): string {
  return answer === 'accept'
    ? page(
        `${PRODUCT_NAME}: rules in use`,
        `<h1>In use</h1>\n<p>The rules ${escapeHtml(from)} suggested are now your rules.</p>\n${BACK}`,
        { owner: RULES_PAGE_PATH },
      )
    : page(`${PRODUCT_NAME}: rejected`, `<h1>Rejected</h1>\n<p>Your rules stay as they were.</p>\n${BACK}`, {
        owner: RULES_PAGE_PATH,
      });
}

/** One page for every answer that cannot be taken, whatever the reason. Anyone may get it, so it has the mark alone. */
export function rulesFailedPage(): string {
  return page(
    `${PRODUCT_NAME}: this did not work`,
    `<h1>This did not work</h1>\n<p>Nothing changed. The suggestion may have been answered already, or replaced by a newer one.</p>\n<p><a class="button" href="${RULES_PAGE_PATH}">See what waits now</a></p>`,
  );
}
