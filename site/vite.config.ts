import { defineConfig } from 'vite';

// The policy the built page runs under: nothing from another origin, and no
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

export default defineConfig({
  // The playground imports the policy engine from src/policy, above this folder.
  server: { fs: { allow: ['..'] } },
  build: {
    // Small assets would otherwise be inlined as data: URLs, which the policy refuses.
    assetsInlineLimit: 0,
  },
  plugins: [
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
