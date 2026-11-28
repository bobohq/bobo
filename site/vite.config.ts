import { readFileSync } from 'node:fs';

import { defineConfig } from 'vite';

// Written with their extensions: Node loads this file and what it imports as they are.
import { COOKBOOK_FILE, RECIPES, recipeFile } from './src/cookbook/recipes.ts';
import { withCookbook } from './src/cookbook/render.ts';
import { withDocsChrome } from './src/docs/chrome.ts';
import { DOCS_PAGES, docsFile } from './src/docs/pages.ts';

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

/** The docs page a file is, if it is one: site/docs/<slug>/index.html. */
const docsSlug = (filename: string): string | undefined =>
  /\/docs\/([^/]+)\/index\.html$/.exec(filename.replaceAll('\\', '/'))?.[1];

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

export default defineConfig({
  // The playground imports the policy engine from src/policy, above this folder.
  server: { fs: { allow: ['..'] } },
  build: {
    // Small assets would otherwise be inlined as data: URLs, which the policy refuses.
    assetsInlineLimit: 0,
    // One entry for the landing page, one for each docs page, and one for each cookbook page.
    rolldownOptions: {
      input: [
        'index.html',
        ...DOCS_PAGES.map((page) => docsFile(page.slug)),
        COOKBOOK_FILE,
        ...RECIPES.map((recipe) => recipeFile(recipe.slug)),
      ],
    },
  },
  plugins: [
    {
      // Every docs page gets the same top bar, list of pages and footer.
      name: 'docs-chrome',
      transformIndexHtml: {
        order: 'pre',
        handler: (html, context) => {
          const slug = docsSlug(context.filename);
          return slug === undefined ? html : withDocsChrome(html, slug);
        },
      },
    },
    {
      // Every cookbook page is written by the build, from its recipe and its rule file.
      name: 'cookbook-pages',
      transformIndexHtml: {
        order: 'pre',
        handler: (html, context) => {
          const page = cookbookPage(context.filename);
          return page === undefined ? html : withCookbook(html, page.slug, recipeRuleFile);
        },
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
