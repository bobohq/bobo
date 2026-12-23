// The shell every docs page and every cookbook page shares: the top bar, the
// menu, the masthead, "On this page", the previous and next cards and the
// footer. They are written here once and put around each page by the build
// (see vite.config.ts).
//
// A docs page is its own text between two markers:
//
//   <!-- docs:header -->
//   <main class="doc">
//     <h1>...</h1>
//     <p class="lede">...</p>
//     ...
//   </main>
//   <!-- docs:footer -->
//
// The h1 and the lede go into the masthead, the h2 and h3 headings into "On
// this page", and the code blocks get their bar and colours (code.ts). The
// cookbook pages take the same shell (see ../cookbook/render.ts).
//
// The GitHub button and the line about the release are launch markers, which
// the build fills in from ../launch.ts.
//
// Everything here is fixed text. Nothing a visitor or a bot wrote reaches it.
//
// vite.config.ts imports this file, so its own imports are written with the
// extension: Node loads the config and what it imports as they are.

import { RECIPES } from '../cookbook/recipes.ts';
import { withCode } from './code.ts';
import { contentsList, headingsOf, type Heading } from './contents.ts';
import { escapeHtml } from './markup.ts';
import { DOCS_GROUPS, DOCS_HOME, DOCS_PAGES, docsPath, MENU, waysOn } from './pages.ts';

const BRAND_MARK =
  '<svg viewBox="0 0 34 20" aria-hidden="true"><line x1="5" y1="10" x2="29" y2="10" stroke="currentColor" stroke-width="2.5"/><circle cx="5" cy="10" r="4" fill="currentColor"/><circle cx="29" cy="10" r="4" fill="currentColor"/><circle class="brand-ring" cx="17" cy="10" r="6.5" stroke="currentColor" stroke-width="2.5"/></svg>';

const CHEVRON =
  '<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const ARROW = (d: string): string =>
  `<svg class="arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ARROW_BACK = ARROW('M13 8H3M7 4L3 8l4 4');
const ARROW_ON = ARROW('M3 8h10M9 4l4 4-4 4');

/** The tracks from behind the front page's headline, drawn once and still. Decoration: no signal, no outcome. */
const TRACKS = `<svg class="masthead-scene" viewBox="0 0 600 320" aria-hidden="true"><path class="far" d="M436.5 148.3L503.5 148.3M440.7 141.9L499.3 141.9M444.3 136.2L495.7 136.2M447.4 131.3L492.6 131.3M450.2 126.9L489.8 126.9M452.6 123.1L487.4 123.1M454.8 119.8L485.2 119.8M456.6 116.9L483.4 116.9M458.3 114.3L481.7 114.3M459.7 112.1L480.3 112.1M461 110.1L479 110.1M462.1 108.4L477.9 108.4M463.1 106.8L476.9 106.8M463.9 105.5L476.1 105.5M464.7 104.3L475.3 104.3M465.3 103.3L474.7 103.3M465.9 102.4L474.1 102.4M466.4 101.6L473.6 101.6M466.8 100.9L473.2 100.9"/><path class="far" d="M447 150.8L469.8 96.6M493 150.8L470.2 96.6M315.9 134.3L467.7 96.6M348.1 134.3L468.2 96.6M599.6 134.3L471.9 96.6M631.8 134.3L472.4 96.6"/><path d="M416.3 223.8L448 148.3M523.7 223.8L492 148.3M137.3 223.8L148.1 220.5L159.7 217.2L172.2 213.9L185.5 210.7L199.7 207.4L214.8 204.1L230.7 200.8L247.4 197.5L265 194.3L283.2 191L302 187.7L321.3 184.4L340.9 181.1L360.4 177.8L379.6 174.6L397.8 171.3L414.5 168L428.7 164.7L439 161.4L443.9 158.2M244.6 223.8L252.6 220.5L261.5 217.2L271.2 213.9L281.8 210.7L293.3 207.4L305.6 204.1L318.7 200.8L332.7 197.5L347.5 194.3L363 191L379 187.7L395.6 184.4L412.4 181.1L429.2 177.8L445.6 174.6L461.1 171.3L475 168L486.4 164.7L494 161.4L496.1 158.2M702.5 223.8L691.2 220.8L679.4 217.8L666.9 214.8L653.8 211.8L640.1 208.7L625.8 205.7L611 202.7L595.7 199.7L580 196.7L564 193.7L547.7 190.7L531.4 187.7L515.3 184.7L499.6 181.7L484.6 178.7L470.9 175.7L458.8 172.7L449.3 169.7L443.1 166.7L441.6 163.6M809.8 223.8L796 220.8L781.7 217.8L766.6 214.8L751 211.8L734.8 208.7L718 205.7L700.7 202.7L682.8 199.7L664.6 196.7L646 193.7L627.3 190.7L608.5 187.7L589.8 184.7L571.6 181.7L554.1 178.7L537.8 175.7L523.2 172.7L511.2 169.7L502.5 166.7L498.4 163.6"/><path class="near" d="M228.5 671L419.2 217.1M711.5 671L520.8 217.1M-1036.5 671L-838.3 595.3L-640.1 519.7L-441.8 444L-243.6 368.4L-45.4 292.7L160.3 217.1M-553.5 671L-418.8 595.3L-284.2 519.7L-149.5 444L-14.8 368.4L119.9 292.7L262 217.1M1608.5 671L1458.7 595.3L1308.9 519.7L1159.1 444L1009.3 368.4L859.5 292.7L676.5 217.1M2091.5 671L1878.1 595.3L1664.8 519.7L1451.4 444L1238.1 368.4L1024.7 292.7L778.2 217.1"/></svg>`;

const topBar = (first: string): string => `<header class="top docs-top">
${first}  <div class="marks">
    <a class="brand" href="/" aria-label="bobo, back to the front page">
      ${BRAND_MARK}
      bobo
    </a>
    <a class="docs-mark" href="${DOCS_HOME.path}">Docs</a>
  </div>
  <nav class="nav" aria-label="Site">
    <a href="/#why" class="hide-s">Why</a>
    <a href="${docsPath('getting-started')}" class="hide-s">Getting started</a>
    <a href="/cookbook/">Cookbook</a>
    <a href="${docsPath('limits')}" class="hide-s">Limits</a>
    <!-- launch:github -->
  </nav>
</header>`;

/** The top bar of a page outside the shell, with links that work from anywhere. */
export const siteHeader = (): string => topBar('');

/** The same bar in the shell, where a menu stands before the text: the first Tab offers the way past it. */
export const docsHeader = (): string => topBar('  <a class="skip" href="#text">Skip to the text</a>\n');

/** The groups of the menu, with the page being read marked. */
const menuGroups = (current: string): string =>
  MENU.map(
    ({ title, entries }) => `  <p class="menu-title">${title}</p>
  <ul>
${entries
  .map(({ path, title: name }) => `    <li><a href="${path}"${path === current ? ' aria-current="page"' : ''}>${escapeHtml(name)}</a></li>`)
  .join('\n')}
  </ul>`,
  ).join('\n');

/**
 * The menu, twice: beside the text on a wide screen, and folded above it on a
 * narrow one. The styles show one of the two, so a reader never meets both,
 * and neither needs a script.
 */
const menu = (current: string, name: string): string => `<nav class="docs-nav" aria-label="Docs pages">
${menuGroups(current)}
</nav>
<details class="fold docs-pick">
  <summary><span class="fold-name">Menu</span> <span class="fold-now">${escapeHtml(name)}</span>${CHEVRON}</summary>
  <nav aria-label="Docs pages">
${menuGroups(current)}
  </nav>
</details>`;

const masthead = (crumbs: string, title: string, lede: string): string => `<div class="masthead">
    ${TRACKS}
    <div class="masthead-text">
      ${crumbs}<h1>${title}</h1>
      <p class="lede">${lede}</p>
    </div>
  </div>`;

const way = (kind: 'previous' | 'next', { path, title }: { path: string; title: string }): string => {
  const words = `<span><small>${kind === 'previous' ? 'Previous' : 'Next'}</small> ${escapeHtml(path === DOCS_HOME.path ? 'All the docs' : title)}</span>`;
  return kind === 'previous'
    ? `<a href="${path}" rel="prev">${ARROW_BACK}${words}</a>`
    : `<a href="${path}" rel="next">${words}${ARROW_ON}</a>`;
};

const waysOnCards = (path: string): string => {
  const { previous, next } = waysOn(path);
  return `<nav class="ways" aria-label="Previous and next page">
      ${way('previous', previous)}
      ${way('next', next)}
    </nav>`;
};

export interface ShellPage {
  /** The page's address, as the menu has it. */
  path: string;
  /** The heading and the lede, as markup. */
  title: string;
  lede: string;
  /** The page's text, as markup, code blocks and all. */
  body: string;
  /** The page holds something as wide as the window, such as a map, so no list stands beside its text. */
  wide?: boolean;
}

const onThisPage = (headings: readonly Heading[], wide: boolean): { fold: string; beside: string } => {
  if (headings.length === 0) return { fold: '', beside: '' };
  const list = contentsList(headings);
  return {
    fold: `<details class="fold docs-fold">
    <summary><span class="fold-name">On this page</span>${CHEVRON}</summary>
    <nav aria-label="On this page">
${list}
    </nav>
  </details>`,
    beside: wide
      ? ''
      : `<nav class="docs-toc" aria-label="On this page">
      <p class="menu-title">On this page</p>
${list}
    </nav>`,
  };
};

/** A page inside the shell, between the top bar and the footer. */
export const docsShell = ({ path, title, lede, body, wide = false }: ShellPage): string => {
  const group = MENU.find(({ entries }) => entries.some((entry) => entry.path === path));
  if (group === undefined) throw new Error(`${path} is not in the menu`);
  const { fold, beside } = onThisPage(headingsOf(body), wide);
  const crumbs = `<nav class="crumbs" aria-label="Where this page is"><a href="${DOCS_HOME.path}">Docs</a><span>${group.title}</span></nav>
      `;
  const name = group.entries.find((entry) => entry.path === path)?.title ?? '';
  return `<div class="docs${wide ? ' docs-wide' : ''}">
${menu(path, name)}
<main class="docs-main" id="text" tabindex="-1">
  ${masthead(crumbs, title, lede)}
  ${fold}
  <div class="docs-body">
    ${beside}
    <div class="docs-text">
${withCode(body)}
    ${waysOnCards(path)}
    </div>
  </div>
</main>
</div>`;
};

const card = (path: string, title: string, summary: string): string =>
  `<li><a href="${path}"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(summary)}</p></a></li>`;

/** The docs home: every page and every recipe, from the lists. */
const docsHome = (title: string, lede: string): string => `<div class="docs docs-home">
${menu(DOCS_HOME.path, 'All the docs')}
<main class="docs-main" id="text" tabindex="-1">
  ${masthead('', title, lede)}
  <div class="docs-body">
    <div class="docs-text">
${DOCS_GROUPS.map(
  (group) => `      <section>
        <h2>${group}</h2>
        <ul class="cards">
${DOCS_PAGES.filter((page) => page.group === group)
  .map((page) => `          ${card(docsPath(page.slug), page.title, page.summary)}`)
  .join('\n')}
        </ul>
      </section>`,
).join('\n')}
      <section>
        <h2>Recipes</h2>
        <div class="recipe-card">
          <div>
            <h3><a href="/cookbook/">The cookbook</a></h3>
            <p>Bots that go well together, each with a complete rule file to copy and a live map to try it on.</p>
          </div>
          <ul>
${RECIPES.map((recipe) => `            <li><a href="/cookbook/${recipe.slug}/">${escapeHtml(recipe.title)}</a></li>`).join('\n')}
          </ul>
        </div>
      </section>
    </div>
  </div>
</main>
</div>`;

export const siteFooter = (): string => `<footer class="foot docs-foot wrap">
  <p class="note"><!-- launch:status --> These pages describe what the code does today, not what is planned.</p>
</footer>

<div class="toast" id="toast" role="status" aria-live="polite" hidden></div>`;

/** Puts a part in at its marker. A page that lacks one would ship without it, so that stops the build. */
export const fill = (html: string, marker: string, part: string, page: string): string => {
  if (html.split(marker).length !== 2) throw new Error(`${page} must have the marker ${marker} exactly once`);
  return html.replace(marker, () => part);
};

const MAIN = /<main class="doc">\s*<h1>([\s\S]*?)<\/h1>\s*<p class="lede">([\s\S]*?)<\/p>([\s\S]*)<\/main>/;

/**
 * Puts a docs page into the shell. `slug` is undefined for the docs home. A
 * page that is not in the list, that does not start with an h1 and a lede, or
 * that has a section "On this page" could not lead to, stops the build.
 */
export const withDocsChrome = (html: string, slug: string | undefined): string => {
  const name = `docs page "${slug ?? 'home'}"`;
  if (slug !== undefined && !DOCS_PAGES.some((page) => page.slug === slug)) {
    throw new Error(`${name} is not listed in site/src/docs/pages.ts`);
  }
  const [main, title = '', lede = '', body = ''] = MAIN.exec(html) ?? [];
  if (main === undefined) throw new Error(`${name} must have one <main class="doc"> that starts with an h1 and a lede`);
  const unnamed = /<h[23](?![^>]*\sid=)[^>]*>[\s\S]*?<\/h[23]>/.exec(body)?.[0];
  if (unnamed !== undefined) throw new Error(`${name} has a heading with no id: ${unnamed}`);
  if (slug === undefined && body.replace(/<!--[\s\S]*?-->/g, '').trim() !== '') {
    throw new Error(`${name} is written from the lists: it takes an h1 and a lede, and no text of its own`);
  }
  const shell = slug === undefined ? docsHome(title, lede) : docsShell({ path: docsPath(slug), title, lede, body: `<div class="doc">${body}</div>` });
  const page = html.replace(main, () => shell);
  return fill(fill(page, '<!-- docs:header -->', docsHeader(), name), '<!-- docs:footer -->', siteFooter(), name);
};
