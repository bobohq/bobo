// Writes the cookbook pages: the list of recipes, and one page per recipe.
//
// Every cookbook page is the same small file (site/cookbook/**/index.html)
// with three markers. The build puts the page in at the markers (see
// vite.config.ts), from the recipe's entry in recipes.ts and the text of its
// rule file. So a recipe is written once, and its page cannot drift from it.
//
// What a page shows of a message's outcome is not written here. The map and
// the ready-made messages are filled in by ./main.ts in the browser, from what
// the policy engine decides.
//
// vite.config.ts imports this file, so its imports are written with their
// extensions: Node loads the config and what it imports as they are.

import { siteFooter, siteHeader } from '../docs/chrome.ts';
import {
  COOKBOOK_PATH,
  FACT_QUESTIONS,
  RECIPES,
  recipePath,
  type Claim,
  type Fact,
  type Recipe,
} from './recipes.ts';

const FACTS: readonly Fact[] = ['reads_untrusted', 'holds_sensitive', 'acts_outside'];

/** Text as markup. Everything on these pages is written by us, and is escaped all the same. */
export const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const items = (list: readonly string[], indent: string): string =>
  list.map((text) => `${indent}<li>${escapeHtml(text)}</li>`).join('\n');

const claims = (list: readonly Claim[], indent: string): string =>
  list.map(({ id, text }) => `${indent}<li data-claim="${id}">${escapeHtml(text)}</li>`).join('\n');

const SIGNAL_KEY = `<ul class="key" aria-label="Each signal, and the stamp it gives a message">
          <li><svg viewBox="0 0 38 14" aria-hidden="true"><line class="trk" data-state="allow" x1="2" y1="7" x2="36" y2="7"/></svg>Allow<span class="stamp s-passed">Passed</span></li>
          <li><svg viewBox="0 0 38 14" aria-hidden="true"><line class="trk" data-state="ask" x1="2" y1="7" x2="36" y2="7"/></svg>Ask you<span class="stamp s-held">Held</span></li>
          <li><svg viewBox="0 0 38 14" aria-hidden="true"><line class="trk" data-state="block" x1="2" y1="7" x2="36" y2="7"/><line class="bar" data-state="block" x1="19" y1="1" x2="19" y2="13"/></svg>Block<span class="stamp s-refused">Refused</span></li>
        </ul>`;

/**
 * The playground of a recipe page: the same panel as the front page's, with
 * the same ids, which ../playground/map.ts looks up. The bots, the signals and
 * the ready-made messages are drawn by the script from the recipe's rule file.
 */
const panel = (recipe: Recipe): string => `<div class="panel" id="demo" data-recipe="${recipe.slug}">
      <div class="panel-head">
        <p class="panel-note">Simulated bots. Tap a signal to change its rule.</p>
        ${SIGNAL_KEY}
      </div>

      <div class="panel-body">
        <div class="stage">
          <div class="map" id="map">
            <svg class="tracks" aria-hidden="true"></svg>
            <div class="stranger" id="stranger" hidden>Stranger</div>
            <div class="msg" id="msg" hidden></div>
          </div>
          <div class="panel-foot">
            <p class="caption" id="caption" aria-live="polite">The map needs JavaScript. The rule file below does not.</p>
            <div class="panel-actions">
              <button type="button" class="btn on-panel" id="trick" hidden>Play the stranger</button>
              <button type="button" class="btn ghost" id="reset">Reset</button>
            </div>
          </div>
        </div>

        <aside class="side" aria-label="Approvals and log">
          <div class="ask-slot" id="askSlot">
            <p class="ask-idle" id="askIdle">Nothing is waiting for you.</p>
            <div class="ask-card" id="askCard" hidden>
              <p id="askText"></p>
              <small id="askWhy"></small>
              <div class="ask-actions">
                <button type="button" id="askYes">Allow</button>
                <button type="button" id="askNo">Deny</button>
              </div>
              <div class="ask-timer" id="askTimer"><i></i></div>
            </div>
          </div>
          <div class="log-head">
            <h3 class="side-title">Log</h3>
            <button type="button" class="textlink log-more" id="logMore" aria-expanded="false" aria-controls="log" hidden>Show the whole log</button>
          </div>
          <ol class="log" id="log"></ol>
        </aside>
      </div>

      <div class="ready" id="ready" hidden>
        <h3 class="side-title">Ready-made messages</h3>
        <p class="panel-note">Each one shows what the policy engine decides for it now: under the signals as they are, after the messages already sent. Tap one to send it. Reset starts the day again.</p>
        <ul class="ready-list" id="readyList"></ul>
      </div>

      <div class="panel-more">
        <button type="button" class="textlink" id="rulesToggle" aria-expanded="false" aria-controls="rules">Show the rule file</button>
        <div class="rules" id="rules" role="group" aria-label="The rule file behind this map" hidden></div>
      </div>
    </div>`;

const bots = (recipe: Recipe): string =>
  recipe.bots
    .map(
      (bot) => `    <h3>${escapeHtml(bot.name)} <code>${escapeHtml(bot.id)}</code></h3>
    <dl class="facts" data-bot="${bot.id}">
${FACTS.map(
  (fact) =>
    `      <div><dt>${escapeHtml(FACT_QUESTIONS[fact])}</dt><dd data-fact="${fact}">${escapeHtml(bot.why[fact])}</dd></div>`,
).join('\n')}
    </dl>`,
    )
    .join('\n');

/** The page of one recipe, between the top bar and the footer. `ruleFile` is the text of its YAML file. */
export const renderRecipe = (recipe: Recipe, ruleFile: string): string => {
  const at = RECIPES.indexOf(recipe);
  const next = RECIPES[(at + 1) % RECIPES.length] ?? recipe;
  return `<main class="recipe wrap">
  <div class="doc">
    <p class="crumb"><a href="${COOKBOOK_PATH}">Cookbook</a></p>
    <h1>${escapeHtml(recipe.title)}</h1>
    <p class="lede">${escapeHtml(recipe.summary)}</p>

    <h2 id="for-whom">Who it is for</h2>
    <p>${escapeHtml(recipe.forWhom)}</p>

    <h2 id="lets">What it lets the bots do</h2>
    <ul>
${items(recipe.lets, '      ')}
    </ul>

    <h2 id="try">Try it</h2>
    <p>Send a ready-made message, or click a signal to change a rule. Every outcome on this map is decided by the same policy engine the hub runs, under this recipe's rule file.</p>
    <p>On the map you can answer a held message yourself, to see both ways it can end. On a running hub you answer through a link: see <a href="/docs/decisions/#answering">answering a held message</a>.</p>
  </div>

  <div class="recipe-play">
    ${panel(recipe)}
  </div>

  <div class="doc">
    <h2 id="for-and-against">For and against</h2>
    <div class="sides">
      <div>
        <h3>For</h3>
        <ul data-claims="pros">
${claims(recipe.pros, '          ')}
        </ul>
      </div>
      <div>
        <h3>Against</h3>
        <ul data-claims="cons">
${claims(recipe.cons, '          ')}
        </ul>
      </div>
    </div>

    <h2 id="bots">The bots and their risk facts</h2>
    <p>Each bot has three risk facts: your answers to three questions. The path check works from them, and bobo takes your word for them, so answer for the bots you really run. <a href="/docs/rule-file/#bots">More on the risk facts</a></p>
${bots(recipe)}

    <h2 id="rule-file">The rule file</h2>
    <p>This is the complete file, and the one the map above runs. To use it, save it and start the hub with it: <a href="/docs/getting-started/#run">Getting started</a> says how. <a href="/docs/rule-file/">The rule file</a> explains every field.</p>
    <p class="copy-row"><button type="button" class="btn primary" id="copy">Copy the rule file</button> <span id="copied" role="status" aria-live="polite"></span></p>
    <pre tabindex="0"><code data-rule-file="${recipe.slug}" id="ruleFile">${escapeHtml(ruleFile)}</code></pre>

    <h2 id="change-first">What to change first</h2>
    <ul data-claims="changeFirst">
${claims(recipe.changeFirst, '      ')}
    </ul>

    <p class="next"><a href="${recipePath(next.slug)}">Next recipe: ${escapeHtml(next.title)}</a> <a href="${COOKBOOK_PATH}">All recipes</a></p>
  </div>
</main>`;
};

/** The list of recipes, between the top bar and the footer. */
export const renderIndex = (): string => `<main class="recipe wrap">
  <div class="doc">
    <h1>Cookbook</h1>
    <p class="lede">Bundles of bots that go well together, each with a complete rule file to copy. Every recipe says who it is for and what speaks for and against it, and has a live map to try it on.</p>

    <div class="callout">
      <strong>A held message waits for your answer.</strong>
      <p>Where a recipe says ask, or the path check holds a message, the hub holds it and gives you a link to allow it and a link to deny it. A hub on Cloudflare can tell you on Telegram that a message waits; on your own machine, you have to look. On the maps of these pages you can answer a held message yourself, to see both ways it can end.</p>
    </div>

    <p>The bots are named by what they do, not by product. bobo is new, so nobody runs these recipes yet: they are starting points we wrote, and each claim a page makes is checked against the policy engine.</p>
  </div>

  <ul class="recipes">
${RECIPES.map(
  (recipe) => `    <li>
      <a href="${recipePath(recipe.slug)}">
        <h2>${escapeHtml(recipe.title)}</h2>
        <p>${escapeHtml(recipe.summary)}</p>
        <p class="recipe-bots">${escapeHtml(recipe.bots.map((bot) => bot.name).join(', '))}</p>
      </a>
    </li>`,
).join('\n')}
  </ul>
</main>`;

const MARKERS = {
  head: '<!-- cookbook:head -->',
  header: '<!-- site:header -->',
  page: '<!-- cookbook:page -->',
  footer: '<!-- site:footer -->',
} as const;

/** The title and the description of a cookbook page. `undefined` is the list of recipes. */
export const headOf = (recipe: Recipe | undefined): { title: string; description: string } =>
  recipe === undefined
    ? {
        title: 'Cookbook | bobo',
        description:
          'Bundles of bots that go well together, each with a complete rule file, what speaks for and against it, and a live map.',
      }
    : { title: `${recipe.title} | bobo cookbook`, description: recipe.summary };

/**
 * Puts a cookbook page together. `slug` is the recipe's, or `undefined` for
 * the list of recipes. A recipe that is not listed, or a page that lacks a
 * marker, stops the build.
 */
export const withCookbook = (
  html: string,
  slug: string | undefined,
  ruleFileOf: (slug: string) => string,
): string => {
  const recipe = RECIPES.find((each) => each.slug === slug);
  if (slug !== undefined && recipe === undefined) {
    throw new Error(`cookbook page "${slug}" is not listed in site/src/cookbook/recipes.ts`);
  }
  const { title, description } = headOf(recipe);
  const parts = {
    head: `<title>${escapeHtml(title)}</title>\n<meta name="description" content="${escapeHtml(description)}">`,
    header: siteHeader(),
    page: recipe === undefined ? renderIndex() : renderRecipe(recipe, ruleFileOf(recipe.slug)),
    footer: siteFooter(),
  };
  let page = html;
  for (const part of ['head', 'header', 'page', 'footer'] as const) {
    const marker = MARKERS[part];
    if (page.split(marker).length !== 2) {
      throw new Error(`cookbook page "${slug ?? 'index'}" must have the marker ${marker} exactly once`);
    }
    page = page.replace(marker, () => parts[part]);
  }
  return page;
};
