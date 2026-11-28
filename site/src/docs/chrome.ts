// The parts every docs page shares: the top bar, the list of docs pages and
// the footer. They are written here once and put into each page by the build
// (see vite.config.ts), where the page has a marker:
//
//   <!-- docs:header -->   <!-- docs:nav -->   <!-- docs:footer -->
//
// The cookbook pages take the same top bar and footer (see ../cookbook/render.ts).
//
// The GitHub button and the line about the release are launch markers, which
// the build fills in from ../launch.ts.
//
// Everything here is fixed text. Nothing a visitor or a bot wrote reaches it.
//
// vite.config.ts imports this file, so its own import is written with the
// extension: Node loads the config and what it imports as they are.

import { DOCS_PAGES, docsPath } from './pages.ts';

const BRAND_MARK =
  '<svg viewBox="0 0 34 20" aria-hidden="true"><line x1="5" y1="10" x2="29" y2="10" stroke="currentColor" stroke-width="2.5"/><circle cx="5" cy="10" r="4" fill="currentColor"/><circle cx="29" cy="10" r="4" fill="currentColor"/><circle class="brand-ring" cx="17" cy="10" r="6.5" stroke="currentColor" stroke-width="2.5"/></svg>';

/** The same top bar as the landing page, with links that work from another page. */
export const siteHeader = (): string => `<header class="top wrap">
  <a class="brand" href="/" aria-label="bobo, back to the front page">
    ${BRAND_MARK}
    bobo
  </a>
  <nav class="nav" aria-label="Site">
    <a href="/#why" class="hide-s">Why</a>
    <a href="${docsPath('getting-started')}" class="hide-s">Getting started</a>
    <a href="/cookbook/">Cookbook</a>
    <a href="${docsPath('limits')}">Limits</a>
    <!-- launch:github -->
  </nav>
</header>`;

/** The list of docs pages, with the page being read marked. */
const nav = (current: string): string => {
  const items = DOCS_PAGES.map(({ slug, title }) =>
    slug === current
      ? `    <li><a href="${docsPath(slug)}" aria-current="page">${title}</a></li>`
      : `    <li><a href="${docsPath(slug)}">${title}</a></li>`,
  );
  return `<nav class="docs-nav" aria-label="Docs pages">
  <p>Docs</p>
  <ul>
${items.join('\n')}
  </ul>
</nav>`;
};

export const siteFooter = (): string => `<footer class="foot docs-foot wrap">
  <p class="note"><!-- launch:status --> These pages describe what the code does today, not what is planned.</p>
</footer>

<div class="toast" id="toast" role="status" aria-live="polite" hidden></div>`;

const MARKERS = {
  header: '<!-- docs:header -->',
  nav: '<!-- docs:nav -->',
  footer: '<!-- docs:footer -->',
} as const;

/**
 * Puts the shared parts into a docs page. A page that is not in the list, or
 * that lacks a marker, stops the build: a page without its header would
 * otherwise ship quietly.
 */
export const withDocsChrome = (html: string, slug: string): string => {
  if (!DOCS_PAGES.some((page) => page.slug === slug)) {
    throw new Error(`docs page "${slug}" is not listed in site/src/docs/pages.ts`);
  }
  const parts = { header: siteHeader(), nav: nav(slug), footer: siteFooter() };
  let page = html;
  for (const part of ['header', 'nav', 'footer'] as const) {
    const marker = MARKERS[part];
    if (page.split(marker).length !== 2) {
      throw new Error(`docs page "${slug}" must have the marker ${marker} exactly once`);
    }
    page = page.replace(marker, () => parts[part]);
  }
  return page;
};
