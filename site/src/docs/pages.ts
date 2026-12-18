// The docs pages, in the order the list beside every page shows them.
//
// A page is the file site/docs/<slug>/index.html, served at /docs/<slug>/.
// This list is the only place that names them: the build takes its entries
// from it, the shared list of pages is written from it, and the tests check
// that it matches the folders on disk.

export interface DocsPage {
  /** The folder name under site/docs, and the last part of the page's address. */
  slug: string;
  /** The page's name in the list. The page's h1 says the same. */
  title: string;
}

export const DOCS_PAGES: readonly DocsPage[] = [
  { slug: 'getting-started', title: 'Getting started' },
  { slug: 'teams', title: 'Run your bots as a team' },
  { slug: 'rule-file', title: 'The rule file' },
  { slug: 'decisions', title: 'How a message is decided' },
  { slug: 'limits', title: 'Limits' },
];

/** The address of a docs page. */
export const docsPath = (slug: string): string => `/docs/${slug}/`;

/** Where a docs page's file is, from the site folder. */
export const docsFile = (slug: string): string => `docs/${slug}/index.html`;
