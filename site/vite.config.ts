import { readFileSync } from 'node:fs';

import { defineConfig, runnerImport } from 'vite';

// Written with their extensions: Node loads this file and what it imports as they are.
import { COOKBOOK_FILE, COOKBOOK_PATH, RECIPES, recipeFile, recipePath } from './src/cookbook/recipes.ts';
import { withCookbook } from './src/cookbook/render.ts';
import { siteFooter, siteHeader, withDocsChrome } from './src/docs/chrome.ts';
import { DOCS_HOME, DOCS_PAGES, docsFile, docsPath } from './src/docs/pages.ts';
import { SITE_ORIGIN, withLaunch } from './src/launch.ts';

// The policy the built pages run under: nothing from another origin, and no
// inline script or style. The host should send the same policy as a header
// (and add frame-ancestors, which a meta tag cannot set). It is left out of
// the dev server, which injects styles inline for hot reload.
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** The docs page a file is, if it is one: the docs home, or site/docs/<slug>/index.html. */
const docsPage = (filename: string): { slug: string | undefined } | undefined => {
  const file = filename.replaceAll('\\', '/');
  if (file.endsWith(`/${DOCS_HOME.file}`)) return { slug: undefined };
  const slug = /\/docs\/([^/]+)\/index\.html$/.exec(file)?.[1];
  return slug === undefined ? undefined : { slug };
};

/** The cookbook page a file is, if it is one: the list of recipes, or site/cookbook/<slug>/index.html. */
const cookbookPage = (filename: string): { slug: string | undefined } | undefined => {
  const file = filename.replaceAll('\\', '/');
  if (file.endsWith(`/${COOKBOOK_FILE}`)) return { slug: undefined };
  const slug = /\/cookbook\/([^/]+)\/index\.html$/.exec(file)?.[1];
  return slug === undefined ? undefined : { slug };
};

/** The text of a recipe's rule file: the same file the playground loads. */
const recipeRuleFile = (slug: string): string =>
  readFileSync(new URL(`./src/cookbook/recipes/${slug}.yaml`, import.meta.url), 'utf8');

// The maps of the teams page and of the list of recipes run the policy engine, whose imports name no file
// extension. Vite loads such a module; Node, which loads this file, would not.
const { module: teams } = await runnerImport<typeof import('./src/docs/team-map')>('./src/docs/team-map.ts', {
  root: import.meta.dirname,
  configFile: false,
  logLevel: 'error',
});

/** The page shown for an address that has no page. It is in no list and no sitemap. */
const NOT_FOUND_FILE = '404.html';

/** Every page a visitor can be sent to, by its path. The sitemap lists exactly these. */
const PAGE_PATHS = [
  '/',
  DOCS_HOME.path,
  ...DOCS_PAGES.map((page) => docsPath(page.slug)),
  COOKBOOK_PATH,
  ...RECIPES.map((recipe) => recipePath(recipe.slug)),
];

const SOCIAL_CARD = { path: '/social-card.png', width: '1200', height: '630' };

const sitemap = (): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...PAGE_PATHS.map((pagePath) => `  <url><loc>${SITE_ORIGIN}${pagePath}</loc></url>`),
    '</urlset>',
    '',
  ].join('\n');

/** The text of a page's title or description, as written in its head. */
const headText = (html: string, pattern: RegExp): string => {
  const found = pattern.exec(html)?.[1];
  if (found === undefined) throw new Error('a page has no title or no description');
  return found.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'");
};

export default defineConfig({
  // The playground imports the policy engine from src/policy, above this folder.
  server: { fs: { allow: ['..'] } },
  build: {
    // Small assets would otherwise be inlined as data: URLs, which the policy refuses.
    assetsInlineLimit: 0,
    // The polyfill fetches each preloaded file, and the policy allows no fetch.
    modulePreload: { polyfill: false },
    // One entry for the landing page, one for each docs page, and one for each cookbook page.
    rolldownOptions: {
      input: [
        'index.html',
        DOCS_HOME.file,
        ...DOCS_PAGES.map((page) => docsFile(page.slug)),
        COOKBOOK_FILE,
        ...RECIPES.map((recipe) => recipeFile(recipe.slug)),
        NOT_FOUND_FILE,
      ],
    },
  },
  plugins: [
    {
      // Every docs page gets the same shell: top bar, menu, masthead, contents and footer.
      name: 'docs-chrome',
      transformIndexHtml: {
        order: 'pre',
        handler: (html, context) => {
          const page = docsPage(context.filename);
          return page === undefined ? html : withDocsChrome(html, page.slug);
        },
      },
    },
    {
      // A team on a docs page gets a map, drawn from the rule file of its recipe.
      name: 'team-maps',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) =>
          html.replace(/<!-- team-map:([a-z-]+) -->/g, (_marker, slug: string) => teams.teamMap(slug, recipeRuleFile(slug))),
      },
    },
    {
      // Every cookbook page is written by the build, from its recipe and its rule file.
      name: 'cookbook-pages',
      transformIndexHtml: {
        order: 'pre',
        handler: (html, context) => {
          const page = cookbookPage(context.filename);
          return page === undefined ? html : withCookbook(html, page.slug, recipeRuleFile, (slug) => teams.teamDrawing(slug, recipeRuleFile(slug)));
        },
      },
    },
    {
      // A page outside the docs and the cookbook takes the shared top bar and footer here.
      name: 'site-chrome',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) =>
          html.replace('<!-- site:header -->', siteHeader).replace('<!-- site:footer -->', siteFooter),
      },
    },
    {
      // The buttons that depend on the launch, written for the state in src/launch.ts.
      name: 'launch-state',
      transformIndexHtml: { order: 'pre', handler: (html) => withLaunch(html) },
    },
    {
      // Each page names its one address, and carries what a link preview shows.
      name: 'page-head',
      transformIndexHtml: {
        order: 'pre',
        handler: (html, context) => {
          if (context.path.endsWith(`/${NOT_FOUND_FILE}`)) {
            return [{ tag: 'meta', attrs: { name: 'robots', content: 'noindex' }, injectTo: 'head' }];
          }
          const pagePath = context.path.replace(/index\.html$/, '');
          if (!PAGE_PATHS.includes(pagePath)) throw new Error(`${context.path} is not a listed page`);
          const address = `${SITE_ORIGIN}${pagePath}`;
          const property = (name: string, content: string) =>
            ({ tag: 'meta', attrs: { property: name, content }, injectTo: 'head' }) as const;
          return [
            { tag: 'link', attrs: { rel: 'canonical', href: address }, injectTo: 'head' },
            property('og:type', 'website'),
            property('og:site_name', 'bobo'),
            property('og:title', headText(html, /<title>([^<]*)<\/title>/)),
            property('og:description', headText(html, /<meta name="description" content="([^"]*)">/)),
            property('og:url', address),
            property('og:image', `${SITE_ORIGIN}${SOCIAL_CARD.path}`),
            property('og:image:width', SOCIAL_CARD.width),
            property('og:image:height', SOCIAL_CARD.height),
            property('og:image:alt', 'bobo: your bots can talk, you decide what they say'),
            { tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' }, injectTo: 'head' },
          ];
        },
      },
    },
    {
      name: 'sitemap',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemap() });
      },
    },
    {
      name: 'content-security-policy',
      apply: 'build',
      transformIndexHtml: () => [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
          injectTo: 'head-prepend',
        },
      ],
    },
  ],
});
