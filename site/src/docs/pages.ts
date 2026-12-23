// The docs pages, and the menu beside every one of them.
//
// A page is the file site/docs/<slug>/index.html, served at /docs/<slug>/.
// This list is the only place that names them: the build takes its entries
// from it, the menu, the docs home and the previous and next cards are written
// from it, and the tests check that it matches the folders on disk.
//
// The recipes in the menu come from the cookbook's own list, so the menu
// cannot name a recipe that is gone or miss one that was added.

import { COOKBOOK_PATH, RECIPES, recipePath } from '../cookbook/recipes.ts';

/** The groups of the menu that hold docs pages, in order. The recipes come after them. */
export const DOCS_GROUPS = ['Start', 'Reference'] as const;

export interface DocsPage {
  /** The folder name under site/docs, and the last part of the page's address. */
  slug: string;
  /** The page's name in the menu. The page's h1 says the same. */
  title: string;
  /** Where it stands in the menu. Pages of one group follow each other in the list below. */
  group: (typeof DOCS_GROUPS)[number];
  /** What the page is for, in one line, on the docs home. */
  summary: string;
}

/** The pages, in reading order. */
export const DOCS_PAGES: readonly DocsPage[] = [
  {
    slug: 'getting-started',
    title: 'Getting started',
    group: 'Start',
    summary: 'Put your own hub on Cloudflare, or try it on your machine. Then connect two bots and watch them talk.',
  },
  {
    slug: 'teams',
    title: 'Run your bots as a team',
    group: 'Start',
    summary: 'Give each bot one job, say who may ask whom, and start from one of three teams.',
  },
  {
    slug: 'rule-file',
    title: 'The rule file',
    group: 'Reference',
    summary: 'Every field of the file that says which bot may write to which, and about what.',
  },
  {
    slug: 'decisions',
    title: 'How a message is decided',
    group: 'Reference',
    summary: 'The six steps every message goes through, and how you answer one that is held.',
  },
  {
    slug: 'limits',
    title: 'Limits',
    group: 'Reference',
    summary: 'What bobo does not protect against, and what is not built yet.',
  },
];

/** The address of a docs page. */
export const docsPath = (slug: string): string => `/docs/${slug}/`;

/** Where a docs page's file is, from the site folder. */
export const docsFile = (slug: string): string => `docs/${slug}/index.html`;

/** The docs home: the page that leads to all the others. It is not in the menu; the Docs mark leads to it. */
export const DOCS_HOME = { path: '/docs/', file: 'docs/index.html', title: 'Docs' } as const;

/** A page as the menu knows it. */
export interface MenuEntry {
  path: string;
  title: string;
}

export interface MenuGroup {
  title: string;
  entries: readonly MenuEntry[];
}

/** The menu beside every docs page and every cookbook page. */
export const MENU: readonly MenuGroup[] = [
  ...DOCS_GROUPS.map((group) => ({
    title: group,
    entries: DOCS_PAGES.filter((page) => page.group === group).map(({ slug, title }) => ({ path: docsPath(slug), title })),
  })),
  {
    title: 'Recipes',
    entries: [
      { path: COOKBOOK_PATH, title: 'Cookbook' },
      ...RECIPES.map(({ slug, title }) => ({ path: recipePath(slug), title })),
    ],
  },
];

/** Every page in the order the previous and next cards follow: the home first, then the menu from top to bottom. */
const READING_ORDER: readonly MenuEntry[] = [DOCS_HOME, ...MENU.flatMap((group) => group.entries)];

/** The pages before and after a page. After the last one comes the docs home. */
export const waysOn = (path: string): { previous: MenuEntry; next: MenuEntry } => {
  const at = READING_ORDER.findIndex((entry) => entry.path === path);
  const previous = READING_ORDER[at - 1];
  if (previous === undefined) throw new Error(`${path} is not in the menu`);
  return { previous, next: READING_ORDER[at + 1] ?? DOCS_HOME };
};
