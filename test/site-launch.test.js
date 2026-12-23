// The site as it goes online: every link leads somewhere, nothing is fetched
// from another origin, and what waits for the launch says so instead of
// leading nowhere.
//
// The launch state is one value in site/src/launch.ts. These tests hold the
// built site to the state it is in, and check what both states write.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

import { COOKBOOK_PATH, RECIPES, recipePath } from '../site/src/cookbook/recipes';
import { DOCS_HOME, DOCS_PAGES, docsPath } from '../site/src/docs/pages';
import { withoutLaunchLinks } from './site-launch-links';
import { DEPLOY_PATH, LAUNCH_LINKS, LAUNCH_STATE, OPENS, SITE_ORIGIN, withLaunch } from '../site/src/launch';

const root = path.resolve(import.meta.dirname, '..');
const site = path.join(root, 'site');
const read = (file) => readFileSync(path.join(site, file), 'utf8').replaceAll('\r\n', '\n');

/** Every page a visitor can be sent to. The 404 page is not one of them. */
const PAGES = ['/', DOCS_HOME.path, ...DOCS_PAGES.map((page) => docsPath(page.slug)), COOKBOOK_PATH, ...RECIPES.map((recipe) => recipePath(recipe.slug))];
const NOT_FOUND = '404.html';

/** The repository, which is private until the launch. */
const REPOSITORY = /github\.com\/bobohq|bobohq\/bobo/i;
const LINKS = Object.values(LAUNCH_LINKS);

/** Every file of the built site, by its path in site/dist. Filled before the tests run. */
const built = new Map();

beforeAll(async () => {
  const result = await build({ root: site, logLevel: 'silent', build: { write: false } });
  for (const bundle of [result].flat()) {
    for (const file of bundle.output) {
      const content = file.type === 'chunk' ? file.code : file.source;
      built.set(file.fileName, typeof content === 'string' ? content : '');
    }
  }
}, 120_000);

const fileAt = (pathname) => (pathname.endsWith('/') ? `${pathname.slice(1)}index.html` : pathname.slice(1));
/** A file the host serves: written by the build, or copied as it is from site/public. */
const isServed = (file) => built.has(file) || existsSync(path.join(site, 'public', file));
const htmlFiles = () => [...built.keys()].filter((file) => file.endsWith('.html'));
const all = (markup, pattern) => [...markup.matchAll(pattern)].map((match) => match[1]);
const idsIn = (markup) => new Set(all(markup, /\sid="([^"]+)"/g));
const decode = (value) => value.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'");
const metaOf = (html, key) =>
  decode(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)">`).exec(html)?.[1] ?? '');

describe('site launch: the state', () => {
  // The pull request that opened bobo changed this line together with the state.
  it('is launched', () => {
    expect(LAUNCH_STATE).toBe('launched');
  });

  it('names the repository in one file of the site and nowhere else', () => {
    expect(read('src/launch.ts')).toMatch(REPOSITORY);
    for (const link of LINKS) expect(link).toMatch(/^https:\/\/github\.com\/bobohq\/bobo(?:\/|$)/);
    // No script of a page imports that file, so the addresses reach a page only as written links.
    for (const file of ['src/main.ts', 'src/sections.ts', 'src/docs/main.ts', 'src/cookbook/main.ts', 'src/playground/map.ts']) {
      expect(read(file), file).not.toMatch(/(?:from|import)\s*\(?\s*['"][^'"]*launch/);
    }
  });
});

describe('site launch: what the two states write', () => {
  const sources = { 'index.html': read('index.html'), chrome: read('src/docs/chrome.ts') };

  it('before the launch, writes buttons that say when they open, and no link out', () => {
    for (const [name, source] of Object.entries(sources)) {
      const page = withLaunch(source, 'pre-launch');
      expect(page, name).not.toMatch(/<!-- launch:/);
      expect(page, name).not.toMatch(REPOSITORY);
      expect(page, name).not.toMatch(/href="https?:/);
      expect(page, name).toContain(`<button type="button" class="hide-xs" data-preview="${OPENS}. bobo is not released yet.">GitHub</button>`);
      expect(page, name).toContain('bobo is not released yet. It opens on');
    }
    const landing = withLaunch(sources['index.html'], 'pre-launch');
    expect(all(landing, /<button type="button" class="btn primary" data-preview="[^"]+">([^<]+)<\/button>/g)).toEqual([
      'Deploy yours',
      'Deploy yours',
    ]);
    // Next to each, in words, when it opens. Nothing claims the code can be read yet.
    expect(landing.match(new RegExp(`<span class="opens">${OPENS}</span>`, 'g'))).toHaveLength(2);
    expect(landing).not.toMatch(/Read the code|Read the threat model/);
  });

  it('after the launch, writes links to the real pages, and no button that leads nowhere', () => {
    for (const [name, source] of Object.entries(sources)) {
      const page = withLaunch(source, 'launched');
      expect(page, name).not.toMatch(/<!-- launch:/);
      expect(page, name).not.toContain('data-preview');
      expect(page, name).not.toContain(OPENS);
      expect(page, name).not.toContain('It opens on');
      expect(page, name).toContain(`<a class="hide-xs" href="${LAUNCH_LINKS.github}" rel="noopener">GitHub</a>`);
    }
    const landing = withLaunch(sources['index.html'], 'launched');
    const out = [...landing.matchAll(/<a\b[^>]*href="(https:[^"]+)"[^>]*>([^<]+)<\/a>/g)].map((match) => [match[2], match[1]]);
    expect(out).toEqual([
      ['GitHub', LAUNCH_LINKS.github],
      ['Read the code', LAUNCH_LINKS.code],
      ['Read the threat model', LAUNCH_LINKS.threatModel],
    ]);
    // "Deploy yours" stays on the site: it leads to the steps, which start on a computer and end on a phone.
    expect(all(landing, /<a class="btn primary" href="([^"]+)">Deploy yours<\/a>/g)).toEqual([DEPLOY_PATH, DEPLOY_PATH]);
  });

  it('refuses a marker it does not know', () => {
    expect(() => withLaunch('<!-- launch:newsletter -->')).toThrow('no launch slot');
  });

  it('says what a closed button says when it is clicked', () => {
    expect(read('src/sections.ts')).toContain("button.dataset['preview']");
  });

  it('has no sign-up form on any page', () => {
    for (const file of htmlFiles()) {
      expect(built.get(file), file).not.toMatch(/<form\b|<input\b[^>]*type="email"/i);
    }
  });
});

describe('site launch: every built page', () => {
  it('is one of the listed pages or the 404 page', () => {
    expect(htmlFiles().sort()).toEqual([...PAGES.map(fileAt), NOT_FOUND].sort());
  });

  it('links only to pages, anchors and files that exist', () => {
    for (const file of htmlFiles()) {
      const html = built.get(file);
      const links = all(html, /<a\b[^>]*\shref="([^"]*)"/g);
      expect(links.length, file).toBeGreaterThan(2);
      for (const href of links) {
        if (LAUNCH_STATE === 'launched' && LINKS.includes(href)) continue;
        expect(href, `${file}: ${href}`).toMatch(/^[/#]/);
        const [pathname, anchor] = href.split('#');
        // A recording of a step is a file of its own, copied as it is. It has no anchors.
        if (/^\/steps\/[a-z0-9-]+\.webp$/.test(href)) {
          expect(isServed(href.slice(1)), `${file}: ${href}`).toBe(true);
          continue;
        }
        const target = pathname === '' ? html : built.get(fileAt(pathname));
        expect(target, `${file}: ${href}`).toBeDefined();
        if (anchor !== undefined && anchor !== '') expect(idsIn(target ?? ''), `${file}: ${href}`).toContain(anchor);
      }
      // What a page loads: stylesheets, scripts, icons and images, all from the site itself.
      const loaded = [
        ...all(html, /<link\b(?![^>]*rel="canonical")[^>]*\shref="([^"]*)"/g),
        ...all(html, /<(?:script|img|source|video|audio|iframe|embed)\b[^>]*\ssrc="([^"]*)"/g),
      ];
      expect(loaded.length, file).toBeGreaterThan(2);
      for (const address of loaded) {
        expect(address, `${file}: ${address}`).toMatch(/^\/[^/]/);
        expect(isServed(address.slice(1)), `${file}: ${address}`).toBe(true);
      }
    }
  });

  it('leaves no button that leads nowhere without saying so', () => {
    for (const file of htmlFiles()) {
      const html = built.get(file);
      expect(html, file).not.toMatch(/<!-- (?:launch|site|docs|cookbook):/);
      expect(html, file).not.toMatch(/href="(?:#|)"/);
      const closed = all(html, /(<button\b[^>]*data-preview[^>]*>)/g);
      if (LAUNCH_STATE === 'pre-launch') {
        expect(closed.length, file).toBeGreaterThan(0);
        for (const button of closed) expect(button, file).toContain(`data-preview="${OPENS}.`);
        expect(html, file).toContain('bobo is not released yet.');
      } else expect(closed, file).toEqual([]);
    }
  });

  it('makes no request to another origin', () => {
    for (const [file, content] of built) {
      if (file.endsWith('.html')) {
        // An address in an attribute that loads or sends: none is absolute.
        expect(content, file).not.toMatch(/\s(?:src|srcset|poster|action|formaction|data|ping)\s*=\s*["']?(?:https?:)?\/\//i);
        expect(content, file).not.toMatch(/<link\b(?![^>]*rel="canonical")[^>]*\shref="(?:https?:)?\/\//i);
        expect(content, file).not.toMatch(/<meta http-equiv="refresh"/i);
        expect(content, file).not.toMatch(/<(?:iframe|object|embed|form)\b/i);
      }
      if (file.endsWith('.css')) {
        expect(content, file).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//i);
        expect(content, file).not.toMatch(/@import/i);
      }
      if (file.endsWith('.js')) {
        // No way to send or fetch at all, and no address except the SVG namespace.
        expect(content, file).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|serviceWorker/);
        const addresses = content.match(/https?:\/\/[^\s"'`)<>\\]+/g) ?? [];
        for (const address of addresses) expect(address, file).toBe('http://www.w3.org/2000/svg');
      }
    }
  });

  // Other sentences on the pages say bobo is not released. They are prose, not markers, so
  // setting the state to launched fails here until each one is rewritten.
  it('says that bobo is not released only while that is true', () => {
    const saying = htmlFiles().filter((file) => /not released|not a release/.test(built.get(file)));
    if (LAUNCH_STATE === 'pre-launch') expect(saying.length).toBeGreaterThan(0);
    else expect(saying).toEqual([]);
  });

  it('does not name the private repository before the launch', () => {
    for (const [file, content] of built) {
      if (LAUNCH_STATE === 'pre-launch') expect(content, file).not.toMatch(REPOSITORY);
    }
    for (const file of ['robots.txt', '_headers']) {
      expect(read(`public/${file}`), file).not.toMatch(REPOSITORY);
    }
  });
});

describe('site launch: what a search engine and a link preview see', () => {
  it('gives every page its one address, and the same in its preview', () => {
    for (const pagePath of PAGES) {
      const html = built.get(fileAt(pagePath));
      const address = `${SITE_ORIGIN}${pagePath}`;
      expect(all(html, /<link rel="canonical" href="([^"]*)">/g), pagePath).toEqual([address]);
      expect(metaOf(html, 'og:url'), pagePath).toBe(address);
      expect(metaOf(html, 'og:type')).toBe('website');
      expect(metaOf(html, 'og:site_name')).toBe('bobo');
      expect(metaOf(html, 'twitter:card')).toBe('summary_large_image');
      // The preview says what the page says of itself.
      expect(metaOf(html, 'og:title'), pagePath).toBe(decode(/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? ''));
      expect(metaOf(html, 'og:title').length).toBeGreaterThan(8);
      expect(metaOf(html, 'og:description'), pagePath).toBe(metaOf(html, 'description'));
      expect(metaOf(html, 'og:description').length).toBeGreaterThan(20);
    }
    expect(new Set(PAGES.map((pagePath) => metaOf(built.get(fileAt(pagePath)), 'og:title'))).size).toBe(PAGES.length);
  });

  it('shows a card that is a file of the site, of the size it says', () => {
    for (const pagePath of PAGES) {
      const html = built.get(fileAt(pagePath));
      expect(metaOf(html, 'og:image')).toBe(`${SITE_ORIGIN}/social-card.png`);
      expect(metaOf(html, 'og:image:alt').length).toBeGreaterThan(10);
      expect([metaOf(html, 'og:image:width'), metaOf(html, 'og:image:height')]).toEqual(['1200', '630']);
    }
    const card = readFileSync(path.join(site, 'public', 'social-card.png'));
    expect(card.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect([card.readUInt32BE(16), card.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(card.length).toBeLessThan(300_000);
    // Its source is in the repository, takes its colours from the tokens, and is not a page.
    const source = read('card/social-card.html');
    expect(source).toContain('href="../src/styles/tokens.css"');
    expect(source.replace(/<svg[\s\S]*?<\/svg>/g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|https?:/i);
    expect(htmlFiles().some((file) => file.includes('card'))).toBe(false);
  });

  it('lists every page in the sitemap, and nothing else', () => {
    const sitemap = built.get('sitemap.xml') ?? '';
    expect(sitemap.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')).toBe(true);
    expect(all(sitemap, /<loc>([^<]*)<\/loc>/g)).toEqual(PAGES.map((pagePath) => `${SITE_ORIGIN}${pagePath}`));
  });

  it('lets a crawler read the site and points it at the sitemap', () => {
    expect(read('public/robots.txt')).toBe(`User-agent: *\nAllow: /\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`);
  });
});

describe('site launch: the page for an address that has no page', () => {
  const page = () => withoutLaunchLinks(built.get(NOT_FOUND) ?? '');

  it('is built at the path the host looks for, and the host is told to use it', () => {
    expect(page()).not.toBe('');
    expect(read('wrangler.jsonc')).toContain('"not_found_handling": "404-page"');
  });

  it('runs under the same policy, says there is no page, and leads back', () => {
    const html = page();
    expect(html.indexOf('<meta http-equiv="Content-Security-Policy"')).toBeLessThan(html.indexOf('<meta charset'));
    expect(html).not.toMatch(/<style[\s>]|\sstyle\s*=|\son[a-z]+\s*=/i);
    expect(all(html, /<h1>([^<]*)<\/h1>/g)).toEqual(['There is no page here.']);
    expect(html).toContain('<title>Page not found | bobo</title>');
    const links = all(html, /<a\b[^>]*\shref="([^"]*)"/g);
    for (const href of ['/', '/docs/', '/docs/getting-started/', COOKBOOK_PATH, '/docs/limits/']) expect(links).toContain(href);
    // Served for any address, at any depth: every address in it starts at the root.
    for (const address of [...links, ...all(html, /\s(?:src|href)="([^"]*)"/g)]) expect(address, address).toMatch(/^\//);
  });

  it('is kept out of search results, the sitemap and link previews', () => {
    const html = page();
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toMatch(/rel="canonical"|property="og:/);
    expect(built.get('sitemap.xml')).not.toContain('404');
  });
});

describe('site launch: publishing', () => {
  const scripts = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;

  it('has a script that only uploads the built site, with its own configuration', () => {
    expect(scripts['site:deploy']).toBe('wrangler deploy --config site/wrangler.jsonc');
  });

  it('is run by nothing: no other script and no workflow publishes the site', () => {
    for (const [name, script] of Object.entries(scripts)) {
      if (name !== 'site:deploy') expect(script, name).not.toMatch(/site:deploy|wrangler deploy --config site/);
    }
    const workflows = path.join(root, '.github', 'workflows');
    if (existsSync(workflows)) {
      for (const file of ['ci.yml', 'ci.yaml'].filter((each) => existsSync(path.join(workflows, each)))) {
        expect(readFileSync(path.join(workflows, file), 'utf8'), file).not.toMatch(/site:deploy|wrangler deploy/);
      }
    }
  });

  it('leaves the hub\'s own configuration alone', () => {
    const hub = readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8');
    expect(hub).not.toMatch(/bobo-site|bobo\.fyi|site\/dist|not_found_handling/);
  });
});
