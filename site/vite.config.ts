import { defineConfig } from 'vite';

// Written with their extensions: Node loads this file and what it imports as they are.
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

export default defineConfig({
  // The playground imports the policy engine from src/policy, above this folder.
  server: { fs: { allow: ['..'] } },
  build: {
    // Small assets would otherwise be inlined as data: URLs, which the policy refuses.
    assetsInlineLimit: 0,
    // One entry for the landing page and one for each docs page.
    rolldownOptions: {
      input: ['index.html', ...DOCS_PAGES.map((page) => docsFile(page.slug))],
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
