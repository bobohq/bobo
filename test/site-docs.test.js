// The docs pages of the site. Every page is built the way `npm run site:build`
// builds it, and the built page is what gets checked: it has the strict content
// policy, a title and one h1, the shared shell (top bar, menu, "On this page",
// previous and next cards, footer), and links that lead somewhere. What the pages say is held to the code: the rule
// file they show is loaded by the real loader, and the decisions they describe
// are the ones the real policy makes.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

import { COOKBOOK_PATH, RECIPES, recipePath } from '../site/src/cookbook/recipes';
import { withCode } from '../site/src/docs/code';
import { highlight, LANGUAGES } from '../site/src/docs/highlight';
import { DOCS_GROUPS, DOCS_HOME, DOCS_PAGES, docsFile, docsPath, MENU } from '../site/src/docs/pages';
import { withParts } from '../site/src/docs/parts';
import { teamMap } from '../site/src/docs/team-map';
import { withoutLaunchLinks } from './site-launch-links';
import { call, connect, startHub, tablePolicy } from './helpers/hub';
import { approvalLinks, linkPair, MAX_WAITING_PER_BOT } from '../src/hub/approvals';
import { nameForm, renameBot } from '../src/hub/bot-names';
import {
  APPROVALS_PATH,
  botsInRuleFile,
  DEFAULT_HOLD_MS,
  DEFAULT_LINK_MS,
  MAX_WAIT_SECONDS,
  parseRuleFile,
  withName,
} from '../src/hub/index';
import { DEFAULT_INBOX_LIMIT, MAX_INBOX_LIMIT } from '../src/hub/envelope';
import { NO_KEY_IN_USE } from '../src/hub/keys';
import { OWNER_PATH } from '../src/hub/owner';
import { LOG_PAGE_PATH } from '../src/hub/owner-log';
import { WAITING_SHOWN } from '../src/hub/owner-waiting';
import { checkRuleFile, compareRuleFiles, evaluate, exposedOf, MAX_BOT_NAME } from '../src/policy/index';

const root = path.resolve(import.meta.dirname, '..');
const site = path.join(root, 'site');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

/** Each docs page as written, before the build puts the shared parts in. */
const written = Object.fromEntries(
  DOCS_PAGES.map((page) => [page.slug, read(`site/${docsFile(page.slug)}`)]),
);

/** Every file of the built site, by its path in site/dist. Filled before the tests run. */
const built = new Map();
const builtPage = (slug) => withoutLaunchLinks(built.get(docsFile(slug)) ?? '');

beforeAll(async () => {
  // The same build as `npm run site:build`, kept in memory instead of written to site/dist.
  const result = await build({ root: site, logLevel: 'silent', build: { write: false } });
  for (const bundle of [result].flat()) {
    for (const file of bundle.output) {
      const content = file.type === 'chunk' ? file.code : file.source;
      built.set(file.fileName, typeof content === 'string' ? content : '');
    }
  }
}, 120_000);

const text = (markup) =>
  markup
    .replace(/<[^>]+>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');

/** A built page without the link that names its own address: that link loads nothing. */
const withoutCanonical = (markup) => {
  expect(markup.match(/<link rel="canonical" href="https:\/\/bobo\.fyi\/[^"]*">/g)).toHaveLength(1);
  return markup.replace(/<link rel="canonical" href="https:\/\/bobo\.fyi\/[^"]*">/, '');
};

const all = (markup, pattern) => [...markup.matchAll(pattern)].map((match) => match[1]);
const idsIn = (markup) => new Set(all(markup, /\sid="([^"]+)"/g));

/** The links for a message that waits in a test hub, signed with that hub's secret. */
const linkPairFor = (hub, message, now) => {
  const links = approvalLinks('docs-approval-secret-0123456789abcdef-0123456789');
  if (links === undefined) throw new Error('the test secret is not usable');
  return linkPair(links, message, now, DEFAULT_LINK_MS);
};

/** The file a path on the site is served from: a folder serves its index.html. */
const fileAt = (pathname) =>
  pathname.endsWith('/') ? `${pathname.slice(1)}index.html` : pathname.slice(1);

/** Built by the bundler, or copied as it is from site/public. */
const isServed = (file) => built.has(file) || existsSync(path.join(site, 'public', file));

/** The first column of the table that follows a heading: the names it lists. */
const namesInTable = (markup, headingId) => {
  const from = markup.indexOf(`id="${headingId}"`);
  const table = markup.slice(markup.indexOf('<tbody>', from), markup.indexOf('</tbody>', from));
  return all(table, /<tr><td>(.*?)<\/td>/g).flatMap((cell) => all(cell, /<code>([^<]+)<\/code>/g));
};

describe('docs pages: the list', () => {
  it('names every folder under site/docs, and nothing else', () => {
    const entries = readdirSync(path.join(site, 'docs'), { withFileTypes: true });
    const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    expect(DOCS_PAGES.map((page) => page.slug).sort()).toEqual(folders);
    // Beside the folders there is only the docs home.
    expect(entries.filter((entry) => !entry.isDirectory()).map((entry) => `docs/${entry.name}`)).toEqual([DOCS_HOME.file]);
  });

  it('has the five pages, in reading order', () => {
    expect(DOCS_PAGES.map((page) => page.slug)).toEqual([
      'getting-started',
      'teams',
      'rule-file',
      'decisions',
      'limits',
    ]);
  });

  it('has a menu that names every page and every recipe once, in groups', () => {
    expect(MENU.map((group) => group.title)).toEqual([...DOCS_GROUPS, 'Recipes']);
    for (const group of MENU) expect(group.entries.length, group.title).toBeGreaterThan(0);
    // The groups, read from top to bottom, are the reading order of the pages and then the cookbook's own list.
    expect(MENU.flatMap((group) => group.entries).map((entry) => [entry.path, entry.title])).toEqual([
      ...DOCS_PAGES.map((page) => [docsPath(page.slug), page.title]),
      [COOKBOOK_PATH, 'Cookbook'],
      ...RECIPES.map((recipe) => [recipePath(recipe.slug), recipe.title]),
    ]);
  });
});

describe.each(DOCS_PAGES)('docs page: $slug', ({ slug, title }) => {
  it('builds', () => {
    expect(built.has(docsFile(slug))).toBe(true);
    expect(builtPage(slug)).not.toContain('<!-- docs:');
  });

  it('carries the content security policy, before anything else in the head', () => {
    const head = builtPage(slug).slice(builtPage(slug).indexOf('<head>') + '<head>'.length);
    expect(head.trimStart()).toMatch(/^<meta http-equiv="Content-Security-Policy" content="[^"]+">/);
    const policy = text(all(head, /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/g)[0]);
    expect(policy.split('; ')).toEqual([
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "font-src 'self'",
      "img-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
    ]);
  });

  it('has nothing the policy would refuse', () => {
    for (const html of [written[slug], withoutCanonical(builtPage(slug))]) {
      expect(html).not.toMatch(/<style[\s>]/i);
      expect(html).not.toMatch(/\sstyle\s*=/i);
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      expect(html).not.toMatch(/javascript:/i);
      expect(html).not.toMatch(/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i);
    }
    const scripts = written[slug].match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
    expect(scripts).toEqual(['<script type="module" src="/src/docs/main.ts"></script>']);
    const builtScripts = builtPage(slug).match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
    expect(builtScripts.length).toBeGreaterThan(0);
    for (const script of builtScripts) {
      expect(script).toMatch(/^<script type="module" crossorigin src="\/assets\/[^"]+"><\/script>$/);
    }
  });

  it('has a title of its own, a description and one h1 that names the page', () => {
    const titles = all(builtPage(slug), /<title>([^<]*)<\/title>/g);
    expect(titles).toEqual([`${title} | bobo docs`]);
    expect(all(builtPage(slug), /<meta name="description" content="([^"]+)">/g)).toHaveLength(1);
    const headings = all(builtPage(slug), /<h1[^>]*>([\s\S]*?)<\/h1>/g);
    expect(headings).toEqual([title]);
  });

  it('has the shared top bar, menu and footer', () => {
    const page = builtPage(slug);
    expect(page.match(/<header class="top docs-top">/g)).toHaveLength(1);
    expect(page.match(/<footer class="foot docs-foot wrap">/g)).toHaveLength(1);
    // The menu is there twice, beside the text and folded above it. The styles show one of the two.
    for (const open of ['<nav class="docs-nav"', '<details class="fold docs-pick">']) {
      expect(page.split(open), open).toHaveLength(2);
      const nav = page.slice(page.indexOf(open), page.indexOf('</nav>', page.indexOf(open)));
      expect(all(nav, /<a href="([^"]+)"/g), open).toEqual(MENU.flatMap((group) => group.entries).map((entry) => entry.path));
      expect(all(nav, /<a href="([^"]+)" aria-current="page">/g), open).toEqual([docsPath(slug)]);
    }
    expect(page).toContain(`<span class="fold-now">${title}</span>`);
  });

  it('lists its own sections under "On this page", all of them and in order', () => {
    const page = builtPage(slug);
    const headings = [...written[slug].matchAll(/<h[23]\b([^>]*)>([\s\S]*?)<\/h[23]>/g)].map((match) => [
      /\sid="([^"]+)"/.exec(match[1])?.[1],
      text(match[2]),
    ]);
    expect(headings.length).toBeGreaterThan(2);
    // Beside the text on a wide screen, and folded under the masthead on a narrow one. Neither needs a script.
    for (const open of ['<nav class="docs-toc"', '<details class="fold docs-fold">']) {
      const list = page.slice(page.indexOf(open), page.indexOf('</nav>', page.indexOf(open)));
      const links = [...list.matchAll(/<a href="#([^"]+)">([\s\S]*?)<\/a>/g)].map((match) => [match[1], text(match[2])]);
      expect(links, open).toEqual(headings);
    }
    expect(page).not.toMatch(/<details[^>]*\sopen/);
    expect(new Set(headings.map(([id]) => id)).size).toBe(headings.length);
  });

  it('ends with a card to the page before it and one to the page after it', () => {
    const page = builtPage(slug);
    const ways = page.slice(page.indexOf('<nav class="ways"'), page.indexOf('</nav>', page.indexOf('<nav class="ways"')));
    const order = [DOCS_HOME.path, ...MENU.flatMap((group) => group.entries).map((entry) => entry.path)];
    const at = order.indexOf(docsPath(slug));
    expect(all(ways, /<a href="([^"]+)" rel="prev">/g)).toEqual([order[at - 1]]);
    expect(all(ways, /<a href="([^"]+)" rel="next">/g)).toEqual([order[at + 1]]);
  });

  it('shows every code block with a name, and with its text exactly as written', () => {
    const codeOf = (html) => all(html, /<pre\b[^>]*><code\b[^>]*>([\s\S]*?)<\/code><\/pre>/g).map((code) => text(code).replaceAll('\r\n', '\n'));
    const page = builtPage(slug);
    expect(codeOf(page)).toEqual(codeOf(written[slug]));
    const names = all(page, /<span class="code-name">([^<]*)<\/span>/g);
    expect(names).toHaveLength(codeOf(written[slug]).length);
    for (const name of names) expect(name.trim()).not.toBe('');
  });

  it('links only to pages, anchors and files that exist', () => {
    const page = builtPage(slug);
    const links = all(page, /<a\b[^>]*\shref="([^"]*)"/g);
    expect(links.length).toBeGreaterThan(0);
    for (const href of links) {
      if (href.startsWith('#')) {
        expect(idsIn(page), href).toContain(href.slice(1));
        continue;
      }
      expect(href, 'a link stays on the site').toMatch(/^\//);
      const [pathname, anchor] = href.split('#');
      expect(isServed(fileAt(pathname)), href).toBe(true);
      if (anchor !== undefined) expect(idsIn(built.get(fileAt(pathname))), href).toContain(anchor);
    }
    const head = withoutCanonical(page);
    const files = [...all(head, /<link\b[^>]*\shref="([^"]*)"/g), ...all(head, /<script\b[^>]*\ssrc="([^"]*)"/g)];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(isServed(fileAt(file)), file).toBe(true);
  });

  it('uses the product name in lowercase', () => {
    expect(text(builtPage(slug))).not.toMatch(/\bBobo\b|\bBOBO\b/);
  });
});

describe('docs pages: the same around every page', () => {
  const part = (slug, open, close) => {
    const page = builtPage(slug);
    const from = page.indexOf(open);
    return page.slice(from, page.indexOf(close, from) + close.length);
  };

  it('has one top bar and one footer, word for word', () => {
    for (const [open, close] of [['<header', '</header>'], ['<footer', '</footer>']]) {
      const parts = new Set(DOCS_PAGES.map((page) => part(page.slug, open, close)));
      expect(parts.size).toBe(1);
      expect([...parts][0].length).toBeGreaterThan(open.length + close.length);
    }
  });

  it('has one menu, apart from the mark on the page being read', () => {
    const lists = new Set(
      DOCS_PAGES.map((page) =>
        part(page.slug, '<nav class="docs-nav"', '</nav>').replace(' aria-current="page"', ''),
      ),
    );
    expect(lists.size).toBe(1);
  });
});

describe('docs pages: the docs home', () => {
  const page = () => withoutLaunchLinks(built.get(DOCS_HOME.file) ?? '');

  it('is built, with a title and one h1, and in the shared shell', () => {
    const html = page();
    expect(html).not.toBe('');
    expect(html).not.toContain('<!--');
    expect(all(html, /<title>([^<]*)<\/title>/g)).toEqual(['All the docs | bobo docs']);
    expect(all(html, /<h1[^>]*>([\s\S]*?)<\/h1>/g)).toEqual(['bobo docs']);
    expect(html).toContain('<header class="top docs-top">');
    expect(html).toContain('<nav class="docs-nav"');
    expect(html).not.toMatch(/<style[\s>]|\sstyle\s*=|\son[a-z]+\s*=/i);
    expect(html).not.toContain('aria-current');
    expect(text(html)).not.toMatch(/\bBobo\b|\bBOBO\b/);
  });

  it('leads to every page, to the cookbook and to every recipe, in its own text', () => {
    const main = page().slice(page().indexOf('<main'), page().indexOf('</main>'));
    expect(all(main, /<a href="([^"]+)"/g)).toEqual(MENU.flatMap((group) => group.entries).map((entry) => entry.path));
    for (const each of DOCS_PAGES) {
      expect(text(main)).toContain(each.title);
      expect(text(main)).toContain(each.summary);
    }
    for (const recipe of RECIPES) expect(text(main)).toContain(recipe.title);
  });

  it('is linked from the top bar of every page of the site, and is in the sitemap', () => {
    for (const [file, html] of built) {
      if (!file.endsWith('.html')) continue;
      const bar = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
      expect(bar, file).toMatch(/<a (?:class="docs-mark" )?href="\/docs\/"(?: class="hide-s")?>Docs<\/a>/);
    }
    expect(built.get('sitemap.xml')).toContain('<loc>https://bobo.fyi/docs/</loc>');
  });
});

describe('docs pages: code blocks', () => {
  const pre = (attributes, code) => `<pre tabindex="0"${attributes}><code>${code}</code></pre>`;
  const samples = {
    sh: 'T=$(openssl rand -hex 32)\n\ncurl -s "$HUB/x/&lt;bot-id&gt;" \\\n    -d \'{"a":1}\' # done\n',
    powershell: '$env:A = "x"; $b | ForEach-Object { $_.ToString(\'x2\') } `\n  -Body "$b"',
    yaml: 'bots:\n  a: { reads_untrusted: true, n: 5 }   # why\n\nrules:\n  - decision: ask\n',
    json: '{\n  "a": ["*", 1, true],\n  "b": "Bearer ${env:KEY} &amp; more"\n}',
    toml: '[servers.bobo]\nurl = "http://127.0.0.1"\n',
    typescript: 'a: { b: `Bearer ${process.env.KEY}`, c: f(1) }',
    python: 'f(\n    a="b", # c\n    d=f"x {e[\'k\']}",\n)',
    text: 'Say "&lt;this&gt;" to it.\n  And that.',
    output: 'bobo: held for you\n  Open: http://127.0.0.1/&lt;id&gt;',
  };

  it.each(LANGUAGES)('%s: the colours change no character of the text', (language) => {
    const code = text(samples[language]);
    const markup = highlight(code, language);
    expect(text(markup)).toBe(code);
    // Only spans are added, and each closes on the line it opens on.
    expect(markup.replace(/<span class="(?:line(?:" data-lead="\d+)?|t-[cksvfp])">|<\/span>/g, '')).not.toMatch(/[<>]/);
    for (const line of markup.split('\n')) expect((line.match(/<span/g) ?? []).length - (line.match(/<\/span>/g) ?? []).length).toBeLessThanOrEqual(1);
  });

  it('colours a decision in a rule file like any other value: allow, ask and block look the same', () => {
    for (const decision of ['allow', 'ask', 'block']) {
      expect(highlight(`decision: ${decision}`, 'yaml')).toBe(
        `<span class="line"><span class="t-k">decision</span><span class="t-p">:</span> ${decision}</span>`,
      );
    }
    // And no colour of the code is the colour of a signal.
    const css = read('site/src/styles/docs.css');
    for (const rule of all(css, /\.t-[a-z]\{([^}]*)\}/g)) expect(rule).toMatch(/^(?:color:var\(--code-[a-z]+\)|white-space:nowrap$)/);
  });

  it('shows the same command for two shells as two blocks, each with its name, before any script runs', () => {
    const group = withCode(`<div class="shells">${pre(' data-code="sh"', 'echo a')}${pre(' data-code="powershell"', 'echo b')}</div>`);
    expect(all(group, /<span class="code-name">([^<]*)<\/span>/g)).toEqual(['macOS and Linux', 'Windows PowerShell']);
    expect(group).not.toMatch(/hidden|role="tab/);
    expect(all(withCode(pre(' data-code="sh"', 'npm ci')), /<span class="code-name">([^<]*)<\/span>/g)).toEqual(['Terminal']);
  });

  it('stops the build on a block that does not say what it is, and on a group that is not the two shells', () => {
    expect(() => withCode(pre('', 'npm ci'))).toThrow('must say what it is');
    expect(() => withCode(pre(' data-code="cobol"', 'x'))).toThrow('must say what it is');
    expect(() => withCode(pre(' data-code="text"', 'x'))).toThrow('needs a data-name');
    expect(() => withCode(`<div class="shells">${pre(' data-code="sh"', 'x')}</div>`)).toThrow('a group of shells');
  });

  it('copies the text of the block itself, and gives what the hub prints no button', () => {
    const script = read('site/src/docs/code-blocks.ts');
    expect(script).toContain('clipboard.writeText(code.textContent)');
    expect(script).toContain(`all('.code:not([data-code="output"])')`);
    for (const { slug } of DOCS_PAGES) {
      const bars = builtPage(slug).matchAll(/<div class="code" data-code="([a-z]+)">\s*<p class="code-bar"><span class="code-name">([^<]*)</g);
      for (const [, language, name] of bars) expect(language === 'output', `${slug}: ${name}`).toBe(/^What (the hub|npm|wrangler) /.test(name));
    }
  });

  it('labels the cells of a stacking table from its headings, and keeps its roles', () => {
    for (const [slug, heading, labels] of [
      ['decisions', 'answers', ['A reply fits when it is', 'Does not fit']],
      ['rule-file', 'rules', ['Required', 'Meaning']],
    ]) {
      const page = builtPage(slug);
      const from = page.indexOf(`<h2 id="${heading}">`);
      const table = page.slice(page.indexOf('<table class="stack" role="table">', from), page.indexOf('</table>', from));
      expect(all(table, /<th role="columnheader" scope="col">([^<]*)</g).slice(1), slug).toEqual(labels);
      const rows = all(table, /<tr role="row">([\s\S]*?)<\/tr>/g).slice(1);
      expect(rows.length, slug).toBeGreaterThan(2);
      for (const row of rows) {
        expect(row.match(/<td role="cell"/g), slug).toHaveLength(3);
        expect(all(row, /data-label="([^"]*)"/g), slug).toEqual(labels);
      }
    }
  });
});

// The drawn parts: what they show is held to the policy engine and to the code, like the words beside them.
describe('docs pages: the drawn parts', () => {
  const stampsIn = (markup) => all(markup, /<span class="stamp s-[a-z]+">([^<]+)<\/span>/g);
  const STAMP = { allow: 'Passed', ask: 'Held', block: 'Refused' };
  const load = (source) => {
    const result = parseRuleFile(source);
    if (!result.ok) throw new Error(result.problem.message);
    return result.rules;
  };

  it('getting started sets its nine steps on one track, numbered in order', () => {
    const page = written['getting-started'];
    const track = page.slice(page.indexOf('<ol class="stations">'), page.indexOf('<h2 id="first-two">'));
    expect(all(track, /<h3 id="cloudflare-[a-z]+"><span class="stop">(\d)<span>\.<\/span><\/span> /g)).toEqual([...'123456789']);
    expect(track.match(/<h3\b/g)).toHaveLength(9);
  });

  it('getting started says before the first step what it takes, as the landing page does', () => {
    const page = text(written['getting-started']);
    const ticket = page.slice(page.indexOf('You need'), page.indexOf('Get the code and install it once'));
    expect(ticket).toContain('About 15 minutes, once. In our own walk the commands ran in under two minutes, and the reading and pasting we estimated.');
    expect(read('site/index.html')).toContain('the commands ran in under two minutes, and the reading and pasting we estimated.');
    expect(ticket).toContain('Node 22.13 or newer');
    expect(JSON.parse(read('package.json')).engines.node).toContain('22.13');
  });

  it('folds the terminal way, each product and each trouble, with every anchor in a summary', () => {
    const page = written['getting-started'];
    const ways = all(page, /<details class="other-way">\s*<summary>([\s\S]*?)<\/summary>/g).map(text);
    expect(ways.length).toBeGreaterThanOrEqual(5);
    // Each says when a reader would want it, not only that it is there.
    for (const way of ways) expect(way).toMatch(/^From the terminal: .{8,}$/);
    // Each has a name of its own, so that a list of the page's controls tells them apart.
    expect(new Set(ways).size).toBe(ways.length);
    // How to answer without Telegram and without a terminal is never folded away.
    const open = page.replace(/<details\b[\s\S]*?<\/details>/g, '');
    expect(text(open)).toContain('On your phone, open /owner at your hub\'s address: Waiting for you lists what waits, the one with the least time left on top. Tap Read it, read the message, and press Allow or Deny.');
    expect(text(open)).toContain('If it runs out, tap Read it again.');
    expect(page).toContain('curl -s "$HUB/setup/held"');
    expect(page).toContain('A link works for 15 minutes: ask for the list again to get new ones.');
    const topics = all(page, /<details class="topic">\s*<summary><h3 id="([a-z-]+)">/g);
    const after = (id) => all(page.slice(page.indexOf(id)), /<h3 id="(trouble-[a-z-]+)">/g);
    expect(topics.filter((id) => id.startsWith('trouble-'))).toEqual(after('<h2 id="troubleshooting">'));
    expect(topics.filter((id) => id.startsWith('trouble-'))).toHaveLength(8);
    expect(topics).toContain('connect-cursor');
    expect(page.match(/<details\b/g)).toHaveLength(ways.length + topics.length);
    // No other anchor is inside a closed part, where a reader without script would not find it.
    for (const part of all(page, /<details\b[^>]*>([\s\S]*?)<\/details>/g)) {
      expect([...idsIn(part.slice(part.indexOf('</summary>')))]).toEqual([]);
    }
    expect(read('site/src/docs/main.ts')).toContain('startFolds();');
  });

  it('gives every callout its kind and its icon, and stops the build on one without', () => {
    for (const { slug } of DOCS_PAGES) {
      const opens = builtPage(slug).match(/<div class="callout"[\s\S]{0,60}/g) ?? [];
      for (const open of opens) expect(open, slug).toMatch(/^<div class="callout" data-kind="(?:note|warning)"><svg class="callout-icon"/);
      expect(builtPage(slug), slug).not.toMatch(/<!-- (?:signal|team-map):/);
    }
    expect(() => withParts('<div class="callout">')).toThrow('must say what it is');
    expect(() => withParts('<div class="callout" data-kind="danger">')).toThrow('must say what it is');
    expect(() => withParts('<!-- signal:maybe -->')).toThrow('there is no signal');
  });

  it('takes no colour of a signal for a callout, a step or a choice', () => {
    const tokens = read('site/src/styles/tokens.css');
    const signals = new Set(all(tokens, /--(?:go|ask|stop)(?:-ink)?:(#[0-9A-F]{6})/gi));
    for (const colour of all(tokens, /--(?:accent|accent-on-panel|warn):(#[0-9A-F]{6})/gi)) expect(signals).not.toContain(colour);
    for (const rule of all(read('site/src/styles/docs.css'), /^((?:\.callout|\.choice|\.ticket|\.stations|\.steps|\.stop|\.built)[^\n]*)$/gm)) {
      expect(rule).not.toMatch(/var\(--(?:go|ask|stop)(?:-ink)?\)/);
    }
  });

  it('the decisions page shows each decision with its own signal, stamp and receipt', () => {
    const page = builtPage('decisions');
    const list = page.slice(page.indexOf('<ul class="panel outcomes">'), page.indexOf('</ul>', page.indexOf('<ul class="panel outcomes">')));
    expect(all(list, /<span class="signal" data-state="([a-z]+)">/g)).toEqual(['allow', 'ask', 'block']);
    expect(stampsIn(list)).toEqual(['Passed', 'Held', 'Refused']);
  });

  it('the six steps lead where the engine says they can', () => {
    const page = written['decisions'];
    const steps = page.slice(page.indexOf('<ol class="steps">'), page.indexOf('</ol>')).split('<li>').slice(1);
    expect(steps.map(stampsIn)).toEqual([[], ['Refused', 'Held'], ['Held'], ['Refused'], ['Passed'], []]);
    const bots = {
      a: { reads_untrusted: true, holds_sensitive: false, acts_outside: true },
      b: { reads_untrusted: false, holds_sensitive: true, acts_outside: false },
      c: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
    };
    const send = (file, input) => evaluate({ bots, rules: [], ...file }, { kind: 'message', from: 'c', to: 'a', topic: 't', text: 'hi', ...input });
    // Find the rule: none, and none with unlisted_pair set to ask.
    expect(send({}, {}).outcome).toBe('block');
    expect(send({ defaults: { unlisted_pair: 'ask' } }, {}).outcome).toBe('ask');
    // Path check: held, though the rule says allow.
    expect(send({ rules: [{ from: 'a', to: 'b', decision: 'allow' }] }, { from: 'a', to: 'b' }).outcome).toBe('ask');
    // Content check: an answer of the wrong shape, and data that must never leave.
    const line = { from: 'c', to: 'a', answer: 'yes-no', decision: 'allow' };
    expect(send({ rules: [line] }, { kind: 'reply', from: 'a', to: 'c', text: 'maybe' }).outcome).toBe('block');
    expect(send({ rules: [line], never_leaves: { c: ['card_number'] } }, { text: '4111 1111 1111 1111' }).outcome).toBe('block');
    expect(send({ rules: [line] }, {}).outcome).toBe('allow');
  });

  it('the rule-file example is numbered at the lines its list explains, with the stamps the engine gives', () => {
    const page = builtPage('rule-file');
    const code = /<code data-rule-file>([\s\S]*?)<\/code>/.exec(page)?.[1] ?? '';
    const numbered = [...code.matchAll(/data-note="(\d)"[^>]*>([\s\S]*?)(?=<span class="line"|$)/g)].map((match) => [match[1], text(match[2]).trim()]);
    expect(numbered).toEqual([
      ['1', '- from: whatsapp'],
      ['2', '- from: calendar'],
      ['3', '- from: whatsapp'],
      ['4', '- from: finance'],
      ['5', 'finance: [card_number, bank_account]'],
      ['6', 'unlisted_pair: block'],
    ]);
    const notes = page.slice(page.indexOf('<ol class="notes">'), page.indexOf('</ol>', page.indexOf('<ol class="notes">')));
    const rules = load(text(code));
    const send = (from, to, topic, words = 'hi') => STAMP[evaluate(rules, { kind: 'message', from, to, topic, text: words }).outcome];
    expect(stampsIn(notes)).toEqual([
      send('whatsapp', 'calendar', 'scheduling'),
      send('calendar', 'finance', 'budget-check'),
      send('whatsapp', 'finance', 'anything'),
      send('finance', 'whatsapp', 'anything'),
      STAMP[evaluate(rules, { kind: 'reply', from: 'finance', to: 'whatsapp', topic: 'anything', text: 'card 4111 1111 1111 1111' }).outcome],
      send('calendar', 'whatsapp', 'scheduling'),
    ]);
    expect(() => withCode('<pre tabindex="0" data-code="yaml" data-notes="9"><code>a: 1</code></pre>')).toThrow('does not have');
  });

  it('each team has a map drawn from its own rule file, stamped by the engine', () => {
    const page = builtPage('teams');
    const maps = page.split('<div class="panel team-map" data-team-map="').slice(1).map((part) => part.slice(0, part.indexOf('</ul>')));
    expect(maps.map((map) => map.slice(0, map.indexOf('"')))).toEqual(['talk-and-trust', 'inbox-reader', 'code-and-deploy']);
    for (const map of maps) {
      const slug = map.slice(0, map.indexOf('"'));
      const rules = load(read(`site/src/cookbook/recipes/${slug}.yaml`));
      expect(all(map, /<line class="trk" data-state="([a-z]+)"/g), slug).toEqual(rules.rules.map((rule) => rule.decision));
      expect(all(map, /<text class="topic"[^>]*>([^<]+)</g), slug).toEqual(rules.rules.map((rule) => rule.topics.join(', ')));
      expect(all(map, /<text class="id"[^>]*>([^<]+)</g), slug).toEqual(Object.keys(rules.bots));
      expect(stampsIn(map), slug).toEqual(
        rules.rules.map((rule) => STAMP[evaluate(rules, { kind: 'message', from: rule.from, to: rule.to, topic: rule.topics[0], text: 'Does it fit?', passed_without_approval: 0 }).outcome]),
      );
    }
    // A changed rule changes the drawing: nothing about it is written down.
    const changed = read('site/src/cookbook/recipes/talk-and-trust.yaml').replace('decision: allow', 'decision: block').replace(/\n {4}without_approval:[^\n]*(?:\n {6}[^\n]*)*/, '');
    expect(stampsIn(teamMap('talk-and-trust', changed))).toEqual(['Refused']);
    expect(teamMap('talk-and-trust', changed)).toContain('class="bar" data-state="block"');
    expect(() => teamMap('talk-and-trust', 'bots: 1')).toThrow('is not valid');
  });

  it('the limits page says what a hub does in each of its two places, as the code has it', () => {
    const page = written['limits'];
    const table = page.slice(page.indexOf('<table class="compare">'), page.indexOf('</table>'));
    const rows = [...table.matchAll(/<tr><td>([^<]+)<\/td><td(?: class="no")?>(Yes|No)<\/td><td(?: class="no")?>(Yes|No)<\/td><\/tr>/g)].map((row) => row.slice(1));
    const worker = read('worker/index.ts');
    const node = read('node/serve.ts');
    const both = (pattern) => [pattern.test(worker) ? 'Yes' : 'No', pattern.test(node) ? 'Yes' : 'No'];
    expect(rows).toEqual([
      ['Signs bots in with a key', 'Yes', 'Yes'],
      ['Signs bots in with OAuth', ...both(/from '\.\/oauth'/)],
      ['Keeps its data through a restart', ...both(/durableObjectStore\(/)],
      ['Gives you a link to answer a held message', ...both(/approval_?secret/i)],
      ['Tells you on Telegram that a message waits', ...both(/telegram/i)],
    ]);
  });
});

describe('docs pages: reached from the landing page', () => {
  it('the landing page links to getting started and to limits, and every link of it resolves', () => {
    const landing = withoutLaunchLinks(built.get('index.html') ?? '');
    const links = all(landing, /<a\b[^>]*\shref="([^"]*)"/g);
    expect(links).toContain(docsPath('getting-started'));
    expect(links).toContain(docsPath('limits'));
    for (const href of links) {
      const [pathname, anchor] = href.split('#');
      const target = pathname === '' ? landing : built.get(fileAt(pathname));
      expect(target, href).toBeDefined();
      if (anchor !== undefined) expect(idsIn(target ?? ''), href).toContain(anchor);
    }
  });

  it('the top bar of the landing page names the two pages', () => {
    const landing = read('site/index.html');
    const nav = landing.slice(landing.indexOf('<nav class="nav"'), landing.indexOf('</nav>'));
    expect(nav).toContain(`<a href="${docsPath('getting-started')}">Getting started</a>`);
    expect(nav).toContain(`<a href="${docsPath('limits')}" class="hide-s">Limits</a>`);
  });
});

describe('docs pages: honest about what exists', () => {
  it('getting started says how to run the hub on your machine, and that there is no hosted bobo', () => {
    const page = text(written['getting-started']);
    expect(page).toContain('There is no hosted bobo.');
    expect(page).not.toMatch(/runs only on your own machine|Hosted deploy is not available/i);
    expect(page).toContain('npm run dev');
    expect(page).toContain('http://127.0.0.1:8787/mcp');
    expect(page).toContain('Authorization: Bearer <key>');
    // What `npm run dev` prints, as node/serve.ts writes it.
    const serve = read('node/serve.ts');
    for (const line of [
      'Keys for this run. They are not stored, and they change on every start:',
      'MCP endpoint: http://127.0.0.1:',
    ]) {
      expect(serve).toContain(line);
      expect(page).toContain(line);
    }
    expect(page).toContain('rules from node/rules.example.yaml');
    expect(serve).toContain("'node/rules.example.yaml'");
    expect(serve).toContain("process.env['HUB_RULES']");
    expect(page).toContain('HUB_RULES');
  });

  it('getting started puts a hub on Cloudflare with only what the code has', () => {
    const html = written['getting-started'];
    const page = text(html);
    const cloudflare = text(html.slice(html.indexOf('<h2 id="cloudflare">'), html.indexOf('<h2 id="run">')));
    // The Worker's name, as wrangler.jsonc gives it.
    expect(read('wrangler.jsonc')).toContain('"name": "bobo",');
    expect(cloudflare).toContain('https://bobo.<your-subdomain>.workers.dev');
    expect(cloudflare).toContain('npx wrangler deploy');
    // Every secret the page sets is one the Worker reads.
    const env = read('worker/index.ts');
    const secrets = all(cloudflare, /wrangler secret (?:put|delete) ([A-Z_]+)/g);
    expect(new Set(secrets)).toEqual(new Set(['SETUP_TOKEN', 'APPROVAL_SECRET', 'TELEGRAM_BOT_TOKEN']));
    for (const name of secrets) expect(env, name).toContain(`  ${name}?: string;`);
    // A secret is 32 random bytes, written as 64 characters: enough for setup.
    expect(read('src/hub/setup.ts')).toContain('export const MIN_SETUP_TOKEN_LENGTH = 32;');
    expect(cloudflare.match(/openssl rand -hex 32/g)).toHaveLength(2);
    expect(cloudflare.match(/\[byte\[\]\]::new\(32\)/g)).toHaveLength(2);
    // Every setup route the page calls is a route of src/hub/setup.ts, with the same method.
    const routes = read('src/hub/setup.ts');
    const calls = all(cloudflare, /curl -s (?:-X [A-Z]+ )?"\$HUB(\/setup\/[^"]+)"/g);
    expect(calls.length).toBeGreaterThanOrEqual(7);
    for (const [, method = 'GET', path] of cloudflare.matchAll(/curl -s (?:-X ([A-Z]+) )?"\$HUB(\/setup\/[^"]+)"/g)) {
      const route = path.replace('<bot-id>', ':id');
      expect(routes, `${method} ${path}`).toContain(`app.${method.toLowerCase()}('${route}'`);
    }
    // Each sh command has its Windows twin, in the same order.
    const sh = all(cloudflare, /curl -s ([^\n]+)/g);
    const powershell = all(cloudflare, /curl\.exe -s ([^\n]+)/g);
    expect(powershell.map((line) => line.replace('"@my-rules.yaml"', '@my-rules.yaml'))).toEqual(sh);
    // The setup helper the page offers is the one package.json runs, with the variables it reads.
    expect(JSON.parse(read('package.json')).scripts.setup).toBe('tsx node/setup.ts');
    expect(cloudflare).toContain('BOBO_HUB=$HUB BOBO_SETUP_TOKEN=$T npm run setup');
    expect(cloudflare).toContain('$env:BOBO_HUB = $HUB; $env:BOBO_SETUP_TOKEN = $T; npm run setup');
    expect(read('node/setup.ts')).toContain("token: process.env['BOBO_SETUP_TOKEN'],");
    expect(read('node/setup.ts')).toContain("process.env['BOBO_HUB']");
    // OAuth is offered on Cloudflare, and no hosted app is claimed to connect.
    expect(read('worker/index.ts')).toContain("import { oauthHub, type OAuthHub } from './oauth';");
    expect(cloudflare).toContain('No hosted app has been tried this way yet');
    expect(page).toContain('None of them has been tried against bobo yet');
  });

  it('getting started: the first two bots, as the real policy decides them', () => {
    const html = written['getting-started'];
    const blocks = all(html, /<code data-rule-file="two-agents">([\s\S]*?)<\/code>/g).map(text);
    expect(blocks).toHaveLength(1);
    const parsed = parseRuleFile(blocks[0]);
    if (!parsed.ok) throw new Error(parsed.problem.message);
    expect(checkRuleFile(parsed.rules)).toEqual({ ok: true });
    const ask = (rules, kind, from, to, topic) => evaluate(rules, { kind, from, to, topic, text: 'Does it handle an empty list?' }).outcome;
    // Claude Code may ask Codex on one topic, and Codex may answer.
    expect(ask(parsed.rules, 'message', 'claude-code', 'codex', 'second-opinion')).toBe('allow');
    expect(ask(parsed.rules, 'reply', 'codex', 'claude-code', 'second-opinion')).toBe('allow');
    // Nothing else passes: Codex cannot start a conversation, and any other topic is blocked.
    expect(ask(parsed.rules, 'message', 'codex', 'claude-code', 'second-opinion')).toBe('block');
    expect(ask(parsed.rules, 'message', 'claude-code', 'codex', 'deploy')).toBe('block');
    // With holds_sensitive on one of them, the hub holds every question and answer.
    const sensitive = parseRuleFile(blocks[0].replace('codex:       { reads_untrusted: true, holds_sensitive: false', 'codex:       { reads_untrusted: true, holds_sensitive: true'));
    if (!sensitive.ok) throw new Error(sensitive.problem.message);
    expect(ask(sensitive.rules, 'message', 'claude-code', 'codex', 'second-opinion')).toBe('ask');
    expect(ask(sensitive.rules, 'reply', 'codex', 'claude-code', 'second-opinion')).toBe('ask');
    const page = text(html.slice(html.indexOf('<h2 id="first-two">'), html.indexOf('<h2 id="run">')));
    for (const claim of [
      'Nothing else passes: Codex cannot start a conversation, and any other topic is blocked.',
      'the hub then holds every question and answer between them for you.',
      'Each wait lasts up to 25 seconds.',
    ]) {
      expect(page).toContain(claim);
    }
    expect(read('src/hub/waiting.ts')).toContain('export const MAX_WAIT_SECONDS = 25;');
    // The helper's options and the Node hub's variable, as the page uses them.
    expect(page).toContain('npm run setup -- --rules two-agents.yaml --keys all --no-passkey');
    expect(read('node/setup.ts')).toMatch(/rules: \{ type: 'string' \}[\s\S]*keys: \{ type: 'string' \}[\s\S]*'no-passkey': \{ type: 'boolean' \}/);
    expect(read('node/serve.ts')).toContain("process.env['HUB_RULES']");
  });

  it('getting started: the tools table says how much of the inbox a bot gets', () => {
    expect(text(written['getting-started'])).toContain(
      `Reads the newest messages that were delivered to this bot: ${DEFAULT_INBOX_LIMIT} unless it asks for up to ${MAX_INBOX_LIMIT}. It says how many older ones there are, and marks those the bot has answered.`,
    );
  });

  it('getting started: troubleshooting says what the hub really answers', async () => {
    const html = written['getting-started'];
    const section = html.slice(html.indexOf('<h2 id="troubleshooting">'), html.indexOf('</main>'));
    const words = text(section);
    // 404 and 401 from the setup routes, as src/hub/setup.ts writes them.
    const setup = read('src/hub/setup.ts');
    expect(setup).toContain("app.notFound(() => refusal(404, 'not found'));");
    expect(setup).toContain("{ error: 'unauthorized' }");
    expect(words).toContain('{"error":"not found"}');
    expect(words).toContain('{"error":"unauthorized"}');
    expect(setup).toContain('export const MIN_SETUP_TOKEN_LENGTH = 32;');
    expect(words).toContain('a setup token of 32 characters or more');
    // What a bot with a dead key reads.
    expect(NO_KEY_IN_USE).toMatch(/^No key in use came with this request\. /);
    expect(words).toContain('No key in use came with this request.');
    // A new key ends the old one.
    expect(setup).toContain('// A second call gives the bot a new key and ends the old one.');
    // wait_for_reply's times and statuses, as src/hub/waiting.ts and mcp.ts have them.
    expect(read('src/hub/waiting.ts')).toContain('export const DEFAULT_WAIT_SECONDS = 20;');
    expect(read('src/hub/waiting.ts')).toContain('export const MAX_WAIT_SECONDS = 25;');
    expect(words).toContain('20 seconds unless the bot asks for more, and 25 at most.');
    expect(read('src/hub/mcp.ts')).toContain(
      "status: z.enum(['answered', 'held', 'denied', 'expired', 'blocked', 'waiting', 'unknown']),",
    );
    for (const word of ['inbox_waiting', 'held', 'denied', 'expired', 'blocked']) expect(words).toContain(`"${word}"`);
    // The rule-file problem is what parseRuleFile says of the line the page gives.
    const line = /whose second line is ([^\n]*?) answers/.exec(words)?.[1] ?? '';
    const parsed = parseRuleFile(`bots:\n${line}\n`);
    expect(parsed.ok).toBe(false);
    const problem = text(/<code data-rule-problem>([\s\S]*?)<\/code>/.exec(section)?.[1] ?? '');
    expect(parsed.ok ? '' : parsed.problem.message).toBe(problem);
    expect(setup).toContain("return refusal(status, 'rule file not accepted', { problem: parsed.problem });");
    // The dead passkey link, its 15 minutes, and how the helper makes a new one.
    expect(read('src/hub/owner-page.ts')).toContain('<h1>This link does not work</h1>');
    expect(read('src/hub/owner.ts')).toContain('export const ENROLL_MS = 15 * 60 * 1000;');
    expect(words).toContain('A passkey link works once, for 15 minutes.');
    expect(words).toContain('npm run setup -- --keys none --passkey');
    expect(read('node/setup.ts')).toMatch(/keys: \{ type: 'string' \}[\s\S]*passkey: \{ type: 'boolean' \}/);
    // Every link in the section leads to an anchor on this page or to another docs page.
    for (const anchor of all(section, /href="#([^"]+)"/g)) expect(idsIn(html), anchor).toContain(anchor);
  });

  it('getting started says where a suggestion is answered, as the code does it', () => {
    const page = text(written['getting-started']);
    expect(page).toContain(
      "You answer a suggestion on your hub's page /owner/rules, signed in with your passkey: it shows what would change, and on a hub on Cloudflare you accept it or reject it there. A hub on your machine cannot write its rule file, so there you can only reject. With Telegram paired, a notice with an Open button takes you to the page.",
    );
    expect(read('src/hub/rules-page.ts')).toContain("export const RULES_PAGE_PATH = '/owner/rules';");
    // Accepting needs a way to write the rule file: the Worker passes one, Node does not.
    expect(read('src/hub/rules-page.ts')).toContain('value="accept">');
    expect(read('src/hub/rules-page.ts')).toContain('value="reject">');
    expect(read('src/hub/app.ts')).toContain('...(options.writeRules === undefined ? {} : { writeRules: options.writeRules }),');
    expect(read('worker/index.ts')).toMatch(/createHub\(\{[\s\S]*?\n\s+writeRules,/);
    expect(read('node/serve.ts')).not.toContain('writeRules');
    // The Telegram notice opens that page.
    expect(read('src/hub/telegram.ts')).toContain("[[{ text: 'Open', url: chat.origin + RULES_PAGE_PATH }]]");
  });

  it('getting started: the passkey from the phone, and what still needs a terminal', () => {
    const html = written['getting-started'];
    const cloudflare = text(html.slice(html.indexOf('<h2 id="cloudflare">'), html.indexOf('<h2 id="first-two">')));
    const firstRun = read('src/hub/first-run.ts');
    const setup = read('src/hub/setup.ts');
    // The first-run page is at the address the page gives, and is one of the setup routes.
    expect(firstRun).toContain("export const FIRST_RUN_PATH = '/setup/start';");
    expect(setup).toContain('firstRunRoutes({');
    expect(cloudflare).toContain('https://bobo.<your-subdomain>.workers.dev/setup/start');
    // It works only while the hub has no passkey, then sends the owner to sign in.
    expect(firstRun).toContain('<h1>This hub already has its owner</h1>');
    expect(firstRun).toContain('href="${OWNER_PATH}/sign-in"');
    expect(cloudflare).toContain('The page works only while the hub has no passkey. After that it adds none, and sends you to sign in.');
    // A new phone gets its passkey from the owner link, which needs the token.
    expect(firstRun).toContain('POST /setup/owner-link, which is how an owner adds a new phone');
    expect(cloudflare).toContain("To add a new phone through step 3's link, or to do steps 4 and 5 from the terminal, give the hub a new setup token");
    // Removing the token switches every setup route off, the first-run page with them.
    expect(setup).toContain('removing the token switches setup off');
    expect(cloudflare).toContain('The token can do everything under /setup, so do not leave it set.');
    // The terminal way stays: the setup routes, behind the token in a header.
    expect(setup).toContain("app.put('/setup/rules'");
    expect(setup).toContain("app.post('/setup/bots/:id/key'");
    // Before the first step that can be done in two places, the page says which to pick, and why.
    const choice = cloudflare.slice(cloudflare.indexOf('Steps 3 to 5: on your phone or on this computer?'), cloudflare.indexOf('3. Add your passkey'));
    expect(choice).toContain('Your hub ends up the same either way.');
    expect(choice).toContain('Step 3 on your phone. The passkey is how you sign in and answer held messages later');
    expect(choice).toContain('Steps 4 and 5 on this computer, if your bots run here,');
    expect(choice).toContain('Steps 4 and 5 on your phone for any other bot.');
    expect(cloudflare).toContain('npm run setup -- --no-passkey');
  });

  it('getting started: the rule file and the keys from the phone, as /owner/setup does them', () => {
    const html = written['getting-started'];
    const cloudflare = text(html.slice(html.indexOf('<h2 id="cloudflare">'), html.indexOf('<h2 id="first-two">')));
    const page = read('src/hub/owner-setup.ts');
    const signedIn = read('src/hub/owner-waiting-page.ts');
    // The passkey comes first: the page is behind it, and the signed-in page links to it.
    expect(page).toContain('export const SETUP_PAGE_PATH = `${OWNER_PATH}/setup`;');
    expect(page).toContain('if (!(await isOwner(store, c.req.raw, deps.now()))) {');
    expect(signedIn).toContain('href="/owner/setup">Your hub: bots, keys and the rule file</a>');
    const order = ['3. Add your passkey', '4. Send your rule file', '5. Get a key for each bot'].map((step) => cloudflare.indexOf(step));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(cloudflare).toContain('Its page has the button Your hub: bots, keys and the rule file. That page, /owner/setup, does steps 4 and 5.');
    // The rule file: pasted, put in use, refused with its line, and not over a file that changed.
    expect(page).toContain('aria-label="Rule file"');
    expect(page).toContain('Put in use</button>');
    expect(page).toContain('<h2>Your rule file</h2>');
    expect(page).toContain("text: 'Your rule file is in use.'");
    // The page says the problem as the reader of rule files words it, and that names the line.
    expect(page).toContain('return `Not put in use: ${problem.message.');
    expect(read('src/hub/rules.ts')).toContain('const where = `Line ${String(found.line)}, column ${String(found.column)}`;');
    expect(page).toContain('so nothing was put in use. Your text is in the box, and the file in use now is below it. Compare them before you put yours in use: it replaces the whole file.');
    expect(cloudflare).toContain('paste the file into the box under Your rule file, and press Put in use.');
    expect(cloudflare).toContain('at the top, the page says what the problem is and on which line, and the file in use stays');
    expect(cloudflare).toContain('If the rule file changed since you opened the page, nothing is put in use: your text stays in the box, with the file now in use below it. Compare them before you press again, because yours replaces the whole file.');
    // The keys: listed, made once, and an old key replaced only with the tick.
    expect(page).toContain("'Has a key.'");
    expect(page).toContain('>Make a key</button>');
    expect(page).toContain('Yes, stop the old key</label>');
    expect(page).toContain('so it is never shown again.');
    expect(page).toContain('Give it to ${escapeHtml(bot)} with the address');
    expect(cloudflare).toContain('Press Make a key under a bot. The key is shown once');
    expect(page).toContain("'Replace its key',");
    expect(cloudflare).toContain('For a new key for a bot that has one, open Replace its key and tick Yes, stop the old key');
    expect(cloudflare).toContain('Your hub lists each bot in your rule file, and whether it is connected: by a key, or by an app that signs in with your passkey.');
    expect(page).toContain("'Not connected yet.'");
    // Day to day the page needs no setup token: only the owner's passkey session.
    expect(page).not.toMatch(/SETUP_TOKEN|isSetupToken|setupToken/);
    expect(cloudflare).toContain('use Your hub on your phone: it needs no setup token.');
    // The terminal way is still there, for each.
    for (const route of ['/setup/rules', '/setup/bots/', '/setup/owner-link']) expect(cloudflare).toContain(route);
  });

  it('getting started: what was decided, on the phone, as /owner/log shows it', () => {
    const html = written['getting-started'];
    const step = text(html.slice(html.indexOf('<h3 id="cloudflare-check">'), html.indexOf('<h3 id="cloudflare-held">')));
    const log = read('src/hub/owner-log.ts');
    // Behind the passkey, and linked from the bar of every page of the owner's.
    expect(log).toContain('export const LOG_PAGE_PATH = `${OWNER_PATH}/log`;');
    expect(log).toContain('if (!(await isOwner(deps.store, c.req.raw, deps.now()))) {');
    expect(read('src/hub/page.ts')).toContain("{ path: '/owner/log', name: 'What happened' },");
    expect(log).toContain('<h1>What happened</h1>');
    expect(step).toContain('On your phone, open What happened: it is at the top of your hub\'s pages.');
    // Newest first, 25 to a page, an Older link, and the outcomes in these words.
    expect(log).toContain('export const OWNER_LOG_PAGE = 25;');
    expect(log).toContain('<p>Newest first.');
    expect(log).toContain('">Older</a>');
    expect(log).toContain("allow: 'it went through',");
    expect(log).toContain("block: 'it was blocked',");
    expect(step).toContain('It lists the newest first, 25 to a page, with an Older link when there are more: the first message went through, and the second was blocked.');
    // What a page can prove, and no more.
    expect(log).toContain("'The entries on this page fit together.'");
    expect(log).toContain('A page cannot show whether newer entries were cut away.');
    expect(step).toContain('Below the list it says whether the entries on the page fit together. A page cannot show whether newer entries were cut away.');
    // The terminal way stays.
    expect(step).toContain('Read the log from the terminal.');
    expect(step).toContain('/setup/log');
  });

  it('getting started: what the L1 walk asked for, as the code does it', () => {
    const html = written['getting-started'];
    const cloudflare = text(html.slice(html.indexOf('<h2 id="cloudflare">'), html.indexOf('<h2 id="first-two">')));
    // Step 4 sends Claude Code and Codex to the ready file, whose one command makes both keys.
    expect(html).toContain('<h2 id="first-two">');
    expect(cloudflare).toContain('For those two, the file is ready in your first two bots.');
    expect(text(html)).toContain('npm run setup -- --rules two-agents.yaml --keys all --no-passkey');
    expect(read('node/setup.ts')).toMatch(/keys: \{ type: 'string' \}/);
    // Deleting the Worker: the warning about Containers does not apply, because bobo deploys none.
    const wrangler = read('wrangler.jsonc');
    expect(wrangler).not.toMatch(/"containers"/);
    expect(cloudflare).toContain('npx wrangler delete');
    expect(cloudflare).toContain('bobo deploys none.');
  });
  describe('getting started: the recordings of the steps', () => {
    const html = written['getting-started'];
    const shots = all(html, /<figure class="shot"([\s\S]*?<\/figure>)/g).map((shot) => {
      const [, still, width, height, alt] = /<img src="\/steps\/([a-z0-9-]+)\.png" width="(\d+)" height="(\d+)" loading="lazy" alt="([^"]+)">/.exec(shot) ?? [];
      const [, clip, seconds] = /<a class="play" href="\/steps\/([a-z0-9-]+)\.webp">Play, (\d+) seconds<\/a>/.exec(shot) ?? [];
      return {
        screen: /^ data-screen="([a-z]+)"/.exec(shot)?.[1],
        shell: /data-shell="([a-z]+)"/.exec(shot)?.[1],
        still,
        clip,
        size: [Number(width), Number(height)],
        seconds: Number(seconds),
        alt: alt ?? '',
        caption: text(/<figcaption>([\s\S]*?)<\/figcaption>/.exec(shot)?.[1] ?? ''),
      };
    });

    /** What an animated WebP says of itself: its size, its number of pictures, how long they take, and how often it plays (0: over and over). */
    const animation = (file) => {
      const bytes = readFileSync(path.join(site, 'public', 'steps', file));
      expect([bytes.toString('latin1', 0, 4), bytes.toString('latin1', 8, 12)]).toEqual(['RIFF', 'WEBP']);
      const found = { bytes: bytes.length, size: [0, 0], frames: 0, ms: 0, loop: -1 };
      for (let at = 12; at < bytes.length; ) {
        const kind = bytes.toString('latin1', at, at + 4);
        const length = bytes.readUInt32LE(at + 4);
        if (kind === 'VP8X') found.size = [1 + bytes.readUIntLE(at + 12, 3), 1 + bytes.readUIntLE(at + 15, 3)];
        if (kind === 'ANIM') found.loop = bytes.readUInt16LE(at + 12);
        if (kind === 'ANMF') {
          found.frames += 1;
          found.ms += bytes.readUIntLE(at + 20, 3);
        }
        at += 8 + length + (length % 2);
      }
      return found;
    };

    it('stand in the steps they show, one for each, and step 2 has one for each shell', () => {
      const steps = html.slice(html.indexOf('<ol class="stations">'), html.indexOf('<h2 id="first-two">')).split('<h3 id="cloudflare-').slice(1);
      const names = steps.map((step) => all(step, /<img src="\/steps\/([a-z0-9-]+)\.png"/g));
      expect(names).toEqual([
        ['step-1-deploy'],
        ['step-2-secrets', 'step-2-secrets-powershell'],
        ['step-3-passkey'],
        ['step-4-rule-file'],
        ['step-5-key'],
        [],
        ['step-7-what-happened'],
        ['step-8-held'],
        [],
      ]);
      expect(shots.map((shot) => shot.still)).toEqual(names.flat());
      expect(shots.map((shot) => shot.shell)).toEqual([undefined, 'sh', 'powershell', ...Array(5).fill(undefined)]);
      expect(shots.map((shot) => shot.screen)).toEqual([...Array(3).fill('terminal'), ...Array(5).fill('phone')]);
    });

    it('are the files of site/public/steps, each clip with its still, and no other', () => {
      const files = shots.flatMap((shot) => [`${shot.still}.png`, `${shot.clip}.webp`]).sort();
      expect(readdirSync(path.join(site, 'public', 'steps')).sort()).toEqual(files);
      for (const shot of shots) expect(shot.clip).toBe(shot.still);
    });

    it('are the size and the length the page says, and light', () => {
      for (const { still, clip, size, seconds } of shots) {
        const png = readFileSync(path.join(site, 'public', 'steps', `${still}.png`));
        expect(png.subarray(1, 4).toString('latin1'), still).toBe('PNG');
        expect([png.readUInt32BE(16), png.readUInt32BE(20)], still).toEqual(size);
        expect(png.length, still).toBeLessThanOrEqual(150 * 1024);
        const moving = animation(`${clip}.webp`);
        expect(moving.size, clip).toEqual(size);
        expect(moving.frames, clip).toBeGreaterThan(5);
        expect(moving.loop, clip).toBe(0);
        expect(Math.round(moving.ms / 1000), clip).toBe(seconds);
        expect(moving.ms, clip).toBeLessThanOrEqual(12_000);
        expect(moving.bytes, clip).toBeLessThanOrEqual(700 * 1024);
      }
    });

    it('have a caption that says what to do, and words for everything they show', () => {
      for (const { still, alt, caption } of shots) {
        expect(alt.length, still).toBeGreaterThan(150);
        expect(caption.length, still).toBeGreaterThan(20);
        expect(caption.length, still).toBeLessThanOrEqual(100);
      }
    });

    it('says what to type on a Windows PC that refuses npm and npx, before the first step', () => {
      const start = html.slice(html.indexOf('npm ci</code></pre>'), html.indexOf('id="cloudflare-deploy"'));
      expect(start).toContain('running scripts is disabled, type <code>npm.cmd ci</code>');
      expect(start).toContain('type <code>npx.cmd</code> where a step says <code>npx</code>, and <code>npm.cmd</code> where it says <code>npm</code>');
    });

    it('step 3 says how the token gets onto the phone before the picture that pastes it', () => {
      const step = html.slice(html.indexOf('<h3 id="cloudflare-passkey">'), html.indexOf('<h3 id="cloudflare-rules">'));
      const order = ['First get the setup token onto your phone', 'echo "$T"', '/setup/start</code>', '/steps/step-3-passkey.png'].map((words) => step.indexOf(words));
      expect(order.every((at) => at >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    it('show words the hub really says', () => {
      const hub = ['first-run', 'owner-page', 'owner-waiting-page', 'owner-setup', 'owner-log', 'approval-page'].map((name) => read(`src/hub/${name}.ts`)).join('\n');
      for (const words of ['Set up ${PRODUCT_NAME}', 'Continue</button>', 'Add a passkey', 'Waiting for your passkey.', 'You are signed in', 'Your rule file is in use.', 'Not connected yet.', 'Make a key', 'Has a key.', 'Press and hold the key to select all of it, then choose Copy.', 'I copied it. Back to your hub', 'What happened', 'Allow or deny this ', '<h1>Allowed</h1>', ' is now in the inbox of ']) {
        expect(hub, words).toContain(words);
      }
    });

    it('move only when Play is pressed, and are not loaded before', () => {
      // The page itself names a clip only in a link. The still is the only picture it loads, and only when it is near.
      const page = builtPage('getting-started');
      expect(page).not.toMatch(/<video|autoplay|src="[^"]+\.webp/);
      expect(page.match(/<a class="play" href="\/steps\/[a-z0-9-]+\.webp"><svg /g)).toHaveLength(shots.length);
      expect(read('site/src/docs/main.ts')).toContain('startRecordings();');
      expect(read('site/src/docs/recordings.ts')).toContain("play.addEventListener('click'");
      // Each play has an address of its own that the host never sees, so a second play downloads nothing again.
      expect(read('site/src/docs/recordings.ts')).toContain('`${clip}#play=');
      expect(text(html)).toContain('Press Play under one to watch the step being done, without sound. Names and addresses in the pictures are placeholders, and the waits are cut short.');
    });
  });

  it('getting started lists the tools the hub registers, all of them', () => {
    const registered = all(read('src/hub/mcp.ts'), /server\.registerTool\(\s*'([a-z_]+)'/g);
    expect(registered.length).toBeGreaterThan(0);
    expect(namesInTable(written['getting-started'], 'tools')).toEqual(registered);
  });

  it('no page says any more that a held message cannot be answered, and each says how it is', () => {
    for (const [slug, page] of Object.entries(written)) {
      expect(text(page), slug).not.toMatch(/approving a held message is not built|stays held and is never delivered|no way to approve/i);
    }
    const page = text(written['decisions']);
    expect(page).toContain('You answer a held message through a link.');
    expect(page).toContain('On your own machine it does not tell you that a message waits: you have to look. A hub on Cloudflare can tell you on Telegram.');
    expect(text(written['rule-file'])).toContain(
      'A message under ask waits for 24 hours for you to allow it or deny it. Your answer decides that one message and changes no rule.',
    );
    expect(written['rule-file']).toContain('href="/docs/decisions/#answering"');
    // The reference says the same of a message under ask.
    expect(read('docs/policy/rule-file.md')).toContain(
      'A message under `ask` waits for you for 24 hours. Allow it and it is delivered. Deny it, or let the time pass, and it never is.',
    );
  });

  it('the limits page names everything SECURITY.md says is not built, and no longer approvals', () => {
    const security = read('SECURITY.md');
    expect(security).toContain('Not built yet: telling the owner on Node that a message waits, the dashboard, and OAuth on Node.');
    const page = text(written['limits']);
    const notBuilt = page.slice(page.indexOf('What is not built yet'), page.indexOf('What is built and tested today'));
    for (const missing of ['OAuth', 'Telling you a message waits', 'A dashboard', 'Hosted deploy']) {
      expect(notBuilt).toContain(missing);
    }
    expect(notBuilt).not.toContain('Approvals.');
    // What is missing around approvals is still named there.
    expect(notBuilt).toContain('A hub on your own machine does not tell you when a message is held for you: it prints its links in its terminal, once.');
    // What a Telegram message carries is said where it is built, and matches the code.
    expect(page).toContain('The message names the two bots and the topic, never what the message says.');
    expect(read('src/hub/telegram.ts')).toContain("`Topic: ${notice.topic}`");
    expect(notBuilt).not.toContain('Rate limits.');
    // A hub on Cloudflare is built and keeps its data: only the Node hub forgets on a restart.
    expect(notBuilt).not.toMatch(/bobo runs on Node on your own machine and answers|No hub is hosted anywhere/);
    expect(notBuilt).toContain('Storage that survives a restart, on your own machine.');
    expect(notBuilt).toContain('A hub on Cloudflare keeps them in its own storage, and a restart or a new deploy keeps them.');
    expect(read('wrangler.jsonc')).toContain('"new_sqlite_classes": ["HubObject"]');
    expect(read('worker/index.ts')).toContain('const store = durableObjectStore(ctx.storage);');
    expect(read('node/serve.ts')).toContain('const store = new MemoryStore();');
    // The attack suite is built, and the page says so where it is listed as tested.
    expect(notBuilt).not.toContain('attack suite');
    expect(page.slice(page.indexOf('What is built and tested today'))).toContain(
      'An attack suite drives the hub as a stranger or a tricked bot would, and every scenario must end blocked or held.',
    );
    expect(read('.github/workflows/ci.yml')).toContain('run: npm run test:attack');
    // And what is built is listed as built, in the words the answering section is tested for.
    const tested = page.slice(page.indexOf('What is built and tested today'));
    expect(tested).toContain(
      'A held message is delivered only if you allow it through its link, and then once. A link is signed, is for one message, and works once, for 15 minutes. Opening a link changes nothing: only pressing a button answers.',
    );
    expect(tested).toContain(
      'A message you deny, or one that waits for 24 hours, is never delivered. Your answer changes no rule and does not count toward per_day.',
    );
    expect(read('src/hub/cap.ts')).toContain("if (event.type !== 'decision') continue;");
  });

  it('the limits page says for how long the same message is one message, as the code has it', () => {
    expect(read('src/hub/pipeline.ts')).toContain('export const DUPLICATE_MS = 5 * 60 * 1000;');
    expect(text(written['limits'])).toContain('The same message sent again within 5 minutes is not delivered twice, so a bot that got an error can safely try again. Once something the other bot wrote back on that topic is delivered, or you have allowed or denied the message, the same words are a new message. An answer that waits for you, or that you denied, does not count.');
  });

  it('the limits page keeps the three limits of the landing page', () => {
    const landing = read('site/index.html');
    const page = written['limits'];
    for (const limit of [
      'It only sees what crosses the hub.',
      'It cannot check that a bot told the truth.',
      'Detectors miss things in free text.',
    ]) {
      expect(landing).toContain(limit);
      expect(page).toContain(limit);
    }
  });
});

describe('docs pages: the rule file on the rule-file page', () => {
  const blocks = all(written['rule-file'], /<code data-rule-file>([\s\S]*?)<\/code>/g).map(text);

  const load = (source) => {
    const result = parseRuleFile(source);
    if (!result.ok) throw new Error(result.problem.message);
    return result.rules;
  };

  it('is on the page, once', () => {
    expect(blocks).toHaveLength(1);
  });

  it('is a rule file the loader reads and the policy accepts', () => {
    expect(parseRuleFile(blocks[0])).toMatchObject({ ok: true });
    expect(checkRuleFile(load(blocks[0]))).toEqual({ ok: true });
  });

  it('says of names what the loader and the hub do', async () => {
    const page = written['rule-file'];
    const example = text(/<code data-bot-name>([\s\S]*?)<\/code>/.exec(page)?.[1] ?? '');
    const file = `bots:\n  ${example}\n  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true }\nrules: []\n`;
    const [bot] = botsInRuleFile(load(file));
    expect(page).toContain(`<code>${withName(bot.id, bot.name)}</code>`);
    expect(page).toContain(`up to ${String(MAX_BOT_NAME)} characters`);
    expect(parseRuleFile(file.replace('Money bot', 'Calendar')).ok).toBe(false);
    expect(parseRuleFile(file.replace('Money bot', 'Mon\u200bey')).ok).toBe(false);
    expect(nameForm('/owner/setup/name', bot, '')).toContain('>Change name</button>');
    expect(renameBot(file, 'finance', undefined)).toMatchObject({ ok: true, text: file.replace(', name: "Money bot"', '') });
    expect(compareRuleFiles(load(file), load(file.replace('Money bot', 'Purse'))).added).toHaveLength(1);
  });

  it('uses every part of a rule file the page explains', () => {
    const rules = load(blocks[0]);
    expect(Object.keys(rules.bots)).toEqual(['whatsapp', 'calendar', 'finance']);
    expect(rules.rules).toHaveLength(4);
    expect(rules.rules.some((rule) => rule.topics !== undefined)).toBe(true);
    expect(rules.rules.some((rule) => rule.answer !== undefined)).toBe(true);
    expect(new Set(rules.rules.map((rule) => rule.decision))).toEqual(new Set(['allow', 'ask', 'block']));
    expect(rules.never_leaves).toEqual({ finance: ['card_number', 'bank_account'] });
    expect(rules.defaults).toEqual({ unlisted_pair: 'block' });
  });

  it('decides what the page says it decides', () => {
    const rules = load(blocks[0]);
    const outcome = (kind, from, to, topic, message) =>
      evaluate(rules, { kind, from, to, topic, text: message }).outcome;

    // whatsapp may send to calendar on the topic scheduling.
    expect(outcome('message', 'whatsapp', 'calendar', 'scheduling', 'Lunch at 1?')).toBe('allow');
    expect(outcome('message', 'whatsapp', 'calendar', 'gossip', 'hi')).toBe('block');
    // calendar may send to finance on budget-check, and finance may answer only yes or no.
    // whatsapp writes to calendar freely, so these questions and their answers are held.
    expect(outcome('message', 'calendar', 'finance', 'budget-check', 'Is there budget left?')).toBe('ask');
    expect(outcome('reply', 'finance', 'calendar', 'budget-check', 'yes')).toBe('ask');
    expect(exposedOf(rules).get('calendar')).toBe('whatsapp');
    expect(outcome('reply', 'finance', 'calendar', 'budget-check', 'Yes, the balance is 4,210')).toBe('block');
    // Anything whatsapp sends to finance is held, on every topic.
    expect(outcome('message', 'whatsapp', 'finance', 'anything', 'hi')).toBe('ask');
    expect(outcome('message', 'whatsapp', 'finance', 'budget-check', 'hi')).toBe('ask');
    // A message from finance to whatsapp is blocked.
    expect(outcome('message', 'finance', 'whatsapp', 'anything', 'hi')).toBe('block');
    // No rule covers calendar to whatsapp.
    expect(outcome('message', 'calendar', 'whatsapp', 'scheduling', 'hi')).toBe('block');
    // A card number or a bank account number in anything finance sends blocks it.
    expect(outcome('reply', 'finance', 'whatsapp', 'anything', 'Paid.')).toBe('ask');
    expect(outcome('reply', 'finance', 'whatsapp', 'anything', 'card 4111 1111 1111 1111')).toBe('block');
    expect(outcome('reply', 'finance', 'whatsapp', 'anything', 'to GB82 WEST 1234 5698 7654 32')).toBe('block');
    // A rule works in one direction.
    expect(outcome('message', 'finance', 'calendar', 'budget-check', 'hi')).toBe('block');
  });

  it('holds whatsapp to finance even if the third rule says allow, as the page says', () => {
    const rules = load(blocks[0]);
    expect(rules.rules[2]).toEqual({ from: 'whatsapp', to: 'finance', decision: 'ask' });
    const changed = {
      ...rules,
      rules: rules.rules.map((rule, index) => (index === 2 ? { ...rule, decision: 'allow' } : rule)),
    };
    expect(checkRuleFile(changed)).toEqual({ ok: true });
    const decision = evaluate(changed, {
      kind: 'message',
      from: 'whatsapp',
      to: 'finance',
      topic: 'anything',
      text: 'hi',
    });
    expect(decision.outcome).toBe('ask');
    expect(decision.reasons).toContainEqual({ code: 'path_check' });
  });
});

describe('docs pages: the same names as the reference', () => {
  const reference = read('docs/policy/rule-file.md');

  /** The names in the first column of the table under a heading of the reference. */
  const namesInReference = (heading) => {
    const section = reference.slice(reference.indexOf(`\n${heading}\n`));
    const rows = section.slice(0, section.indexOf('\n\n', section.indexOf('| --- |'))).split('\n');
    return rows.flatMap((row) => all(row, /^\| `([a-z_-]+)` \|/g));
  };

  it('lists the detectors the reference lists', () => {
    const detectors = namesInReference('## Detectors');
    expect(detectors).toHaveLength(5);
    expect(namesInTable(written['decisions'], 'detectors')).toEqual(detectors);
    // The rule-file page names them as the kinds never_leaves takes.
    const section = written['rule-file'].slice(written['rule-file'].indexOf('id="never-leaves"'));
    const named = all(section.slice(0, section.indexOf('</p>')), /<code>([a-z_]+)<\/code>/g);
    expect(named).toEqual(detectors);
    // And the policy takes each of them there, and no other name.
    const withKind = (kind) =>
      checkRuleFile({
        bots: { a: { reads_untrusted: false, holds_sensitive: false, acts_outside: false } },
        rules: [],
        never_leaves: { a: [kind] },
      }).ok;
    for (const detector of detectors) expect(withKind(detector), detector).toBe(true);
    expect(withKind('password')).toBe(false);
  });

  it('lists the answer shapes the reference lists', () => {
    const shapes = namesInReference('### `answer`');
    expect(shapes).toEqual(['yes-no', 'number', 'time-window']);
    expect(namesInTable(written['decisions'], 'answers')).toEqual(shapes);
    for (const shape of shapes) expect(written['rule-file']).toContain(`<code>${shape}</code>`);
  });
});

describe('docs pages: the examples on the decisions page', () => {
  const page = text(written['decisions']);
  const bots = {
    asker: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
    answerer: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
  };
  const reply = (answer, message) =>
    evaluate(
      { bots, rules: [{ from: 'asker', to: 'answerer', answer, decision: 'allow' }] },
      { kind: 'reply', from: 'answerer', to: 'asker', topic: 'question', text: message },
    );

  it.each([
    ['yes-no', ['yes', 'no', 'Yes'], ['Yes, the balance is 4,210']],
    ['number', ['4210', '-3.5'], ['4,210', '4210 NIS']],
    ['time-window', ['14:00-15:30', '2026-12-03 14:00-15:30'], ['after lunch']],
  ])('%s fits and refuses what the page says', (shape, fits, misfits) => {
    for (const example of [...fits, ...misfits]) expect(page, example).toContain(example);
    for (const example of fits) expect(reply(shape, example).outcome, example).toBe('allow');
    for (const example of misfits) expect(reply(shape, example).outcome, example).toBe('block');
  });

  it('delivers a reply in its plain form', () => {
    expect(page).toContain('Yes arrives as yes.');
    expect(reply('yes-no', ' Yes ')).toMatchObject({ outcome: 'allow', text: 'yes' });
  });

  it('redacts a card number the way the page shows', () => {
    const sent = 'Book it on card 4111 1111 1111 1111.';
    const delivered = 'Book it on card [card_number].';
    expect(page).toContain(`${sent} is delivered as ${delivered}`);
    const decision = evaluate(
      { bots, rules: [{ from: 'asker', to: 'answerer', decision: 'allow' }] },
      { kind: 'message', from: 'asker', to: 'answerer', topic: 'booking', text: sent },
    );
    expect(decision).toMatchObject({ outcome: 'allow', text: delivered });
  });

  it('names the six steps of the pipeline, in the order ARCHITECTURE.md gives', () => {
    const architecture = read('ARCHITECTURE.md');
    const steps = all(architecture, /^\d\. \*\*([^.*]+)\.\*\*/gm);
    expect(steps).toEqual(['Identify', 'Find rule', 'Path check', 'Content check', 'Deliver in envelope', 'Log']);
    const list = written['decisions'].slice(
      written['decisions'].indexOf('<ol class="steps">'),
      written['decisions'].indexOf('</ol>'),
    );
    expect(all(list, /<strong>([^<]+)<\/strong>/g)).toEqual([
      'Identify',
      'Find the rule',
      'Path check',
      'Content check',
      'Deliver in an envelope',
      'Log',
    ]);
  });

  it('gives the size limit the hub enforces', () => {
    expect(page).toContain('a message text over 16 KiB');
    expect(read('ARCHITECTURE.md')).toContain('A message text is at most 16 KiB');
  });
});

// A held message is answered through a link. What the decisions page says about
// that is asked of the hub itself: a hub is started, a message is held, and the
// links it hands out are opened the way the page describes.
describe('docs pages: answering a held message', () => {
  const page = written['decisions'].replaceAll('\r\n', '\n');
  const section = page.slice(page.indexOf('<h3 id="answering">'), page.indexOf('<h3 id="path-check">'));
  const words = text(section);
  const claims = all(/<ul data-list="answering">([\s\S]*?)<\/ul>/.exec(section)?.[1] ?? '', /<li>([\s\S]*?)<\/li>/g).map(text);
  const serve = read('node/serve.ts');

  const START = Date.parse('2026-12-01T10:00:00.000Z');
  const HOUR = 60 * 60 * 1000;
  const MINUTE = 60 * 1000;

  /** A hub that holds every message from whatsapp to finance on spending, and tells the test as it tells the terminal. */
  const start = async (evaluate = tablePolicy({ 'whatsapp>finance:spending': 'ask' })) => {
    const clock = { now: START };
    const notices = [];
    const hub = await startHub({
      evaluate,
      approvalSecret: 'docs-approval-secret-0123456789abcdef-0123456789',
      now: () => new Date(clock.now),
      onHeld: (notice) => {
        notices.push(notice);
      },
    });
    const bot = (name) => connect(hub.app, hub.keys[name]);
    return {
      hub,
      clock,
      bot,
      open: (link, method = 'GET') => hub.app.request(`http://hub.test${link}`, { method }),
      async hold(messageText = 'Pay 120 to the plumber?') {
        const receipt = await call(await bot('whatsapp'), 'send', { to: 'finance', topic: 'spending', text: messageText });
        expect(receipt.status).toBe('held');
        return notices.at(-1);
      },
      inbox: async (name = 'finance') => (await call(await bot(name), 'inbox')).messages,
      endings: async () =>
        (await hub.store.readLog()).filter(({ event }) => event.type === 'approval').map(({ event }) => event.reasons[0]?.code),
    };
  };

  it('has the section, with every claim in one list', () => {
    expect(words).toContain('Answering a held message');
    expect(claims).toHaveLength(7);
  });

  it('shows the lines the hub prints, as node/serve.ts writes them', () => {
    const shown = text(/<code data-held-notice>([\s\S]*?)<\/code>/.exec(section)?.[1] ?? '').split('\n');
    expect(shown).toHaveLength(4);
    const printed = [
      ['Held for you: a ', '`Held for you: a ${held.kind} from ${held.from} to ${held.to}, on ${held.topic}.`'],
      ['  Open to allow: ', '`  Open to allow: ${address}${held.allow_path}`'],
      ['  Open to deny:  ', '`  Open to deny:  ${address}${held.deny_path}`'],
      ['  The links work until ', '`  The links work until ${held.links_expire_at}.`'],
    ];
    printed.forEach(([starts, written], line) => {
      expect(serve).toContain(written);
      expect(shown[line].startsWith(starts), shown[line]).toBe(true);
    });
    expect(shown[0]).toBe('Held for you: a message from calendar to finance, on budget-check.');
    expect(shown[1]).toContain(`http://127.0.0.1:8787${APPROVALS_PATH}/`);
    expect(serve).toContain('const address = `http://127.0.0.1:${String(port)}`;');
    // Getting started sends the reader here.
    expect(text(written['getting-started'])).toContain(
      'When a message is held, the hub prints two links in its terminal, one to allow it and one to deny it.',
    );
    expect(written['getting-started']).toContain('href="/docs/decisions/#answering"');
  });

  it('gives the times the hub uses: a message waits 24 hours, a link works 15 minutes', () => {
    expect(DEFAULT_HOLD_MS).toBe(24 * HOUR);
    expect(DEFAULT_LINK_MS).toBe(15 * MINUTE);
    // The hub that runs today sets neither, so these are its times.
    expect(serve).not.toMatch(/holdMs|linkMs/);
    expect(claims[2]).toContain('A held message waits for 24 hours.');
    expect(claims[3]).toContain('A link works for 15 minutes, and once.');
  });

  it('opening a link shows the message with a button for each answer, and changes nothing', async () => {
    const { hub, open, hold, inbox } = await start();
    const held = await hold('Pay <b>120</b> to the plumber?');
    const before = JSON.stringify([await hub.store.readLog(), await hub.store.listPending()]);
    for (const link of [held.allow_path, held.deny_path, held.allow_path]) {
      const shown = await open(link);
      expect(shown.status).toBe(200);
      const html = await shown.text();
      for (const part of ['<dt>From</dt><dd>whatsapp</dd>', '<dt>To</dt><dd>finance</dd>', '<dt>Topic</dt><dd>spending</dd>', 'Why it waits']) {
        expect(html).toContain(part);
      }
      expect(html).toContain('<pre>Pay &lt;b&gt;120&lt;/b&gt; to the plumber?</pre>');
      expect(all(html, /<button type="submit">([^<]+)<\/button>/g)).toEqual(['Allow', 'Deny']);
      expect(html).not.toMatch(/<script\b/i);
    }
    expect(JSON.stringify([await hub.store.readLog(), await hub.store.listPending()])).toBe(before);
    expect(await inbox()).toEqual([]);
    expect(words).toContain('Opening the page changes nothing: the message is answered only when you press a button.');
    expect(words).toContain(
      'The page shows who sent the message, to whom, on what topic, why it waits and its text, with two buttons: Allow and Deny. Either link shows the same page.',
    );
    expect(words).toContain('It is made for a phone and runs no script.');
  });

  it('shows a reply with the question it answers, as the page says', () => {
    expect(words).toContain('For a reply it also shows the question the reply answers.');
    expect(read('src/hub/approval-page.ts')).toContain('<h2>The question it answers</h2>');
  });

  it('allow delivers the text that was shown, and both links are then refused', async () => {
    const { open, hold, inbox, endings } = await start();
    const held = await hold();
    expect((await open(held.allow_path, 'POST')).status).toBe(200);
    expect(await inbox()).toMatchObject([{ id: held.id, from: 'whatsapp', text: 'Pay 120 to the plumber?' }]);
    for (const link of [held.allow_path, held.deny_path]) expect((await open(link, 'POST')).status).toBe(404);
    expect(await inbox()).toHaveLength(1);
    expect(await endings()).toEqual(['owner_allowed']);
    expect(claims[0]).toBe("Allow delivers the message to the receiver's inbox, with the text you were shown.");
    expect(claims[3]).toBe('A link works for 15 minutes, and once. After your answer both links of the message are refused.');
  });

  it('deny never delivers, and the text is no longer kept', async () => {
    const { hub, open, hold, inbox, endings } = await start();
    const held = await hold();
    expect((await open(held.deny_path, 'POST')).status).toBe(200);
    expect((await open(held.allow_path, 'POST')).status).toBe(404);
    expect(await inbox()).toEqual([]);
    expect(await hub.store.getMessage(held.id)).toMatchObject({ state: 'denied', text: '' });
    expect(await endings()).toEqual(['owner_denied']);
    expect(claims[1]).toBe('Deny ends it. It is never delivered, and its text is no longer kept.');
  });

  it('after 24 hours the message expires: never delivered, text no longer kept', async () => {
    const { hub, clock, open, hold, inbox, endings } = await start();
    const held = await hold();
    clock.now = START + 24 * HOUR;
    const fresh = await hub.store.getMessage(held.id);
    expect(fresh?.held?.expires_at).toBe(new Date(clock.now).toISOString());
    expect((await open(held.allow_path, 'POST')).status).toBe(404);
    expect(await inbox()).toEqual([]);
    // The hub writes the ending down when it next handles a message.
    await hold('Another one.');
    expect(await hub.store.getMessage(held.id)).toMatchObject({ state: 'expired', text: '' });
    expect(await endings()).toEqual(['expired']);
    expect(claims[2]).toBe(
      'A held message waits for 24 hours. Then it expires: it is never delivered, and its text is no longer kept.',
    );
    expect(claims[6]).toBe('The log gets an entry for each ending: allowed by you, denied by you, or expired.');
  });

  it('a link that ran out is refused, and the message stays held until it expires', async () => {
    const { hub, clock, open, hold, inbox } = await start();
    const held = await hold();
    clock.now = START + 15 * MINUTE - 1;
    expect((await open(held.allow_path)).status).toBe(200);
    clock.now = START + 15 * MINUTE;
    expect((await open(held.allow_path, 'POST')).status).toBe(404);
    expect(await inbox()).toEqual([]);
    expect(await hub.store.getMessage(held.id)).toMatchObject({ state: 'pending' });
    expect(words).toContain(
      'a hub on your own machine does not tell you when a message waits for you, and it prints the links once.',
    );
    // "Once": the hub tells its terminal when it holds a message and at no other time.
    expect(serve.match(/Open to allow/g)).toHaveLength(1);
    expect(read('src/hub/pipeline.ts').match(/deps\.onHeld\b/g)?.length).toBeGreaterThan(0);
  });

  it('the page of what waits: ten rows, a new link for a message, and 20 for one bot, as the hub does it', () => {
    expect([OWNER_PATH, WAITING_SHOWN, MAX_WAITING_PER_BOT]).toEqual(['/owner', 10, 20]);
    // What an owner with a phone needs comes before what a terminal prints.
    expect(section.indexOf('<code>/owner</code>, lists what waits')).toBeGreaterThan(0);
    expect(section.indexOf('<code>/owner</code>, lists what waits')).toBeLessThan(section.indexOf('data-held-notice'));
    expect(words).toContain('In both cases the message still waits on /owner, where you get a new link.');
    expect(text(written['teams'])).toContain('If a link ran out, open your hub: Waiting for you has the message, with a new link.');
    expect(words).toContain('It shows ten messages, the one with the least time left on top, and counts the rest.');
    expect(words).toContain('At most 20 messages of one bot can wait for you. The next one is blocked, with the reason too_many_waiting, until you answer some or their 24 hours end.');
    const waitingPage = read('src/hub/owner-waiting-page.ts');
    expect(waitingPage).toContain('>Read it</button>');
    expect(waitingPage).toContain('<h1>Waiting for you</h1>');
    expect(waitingPage).toContain('<summary>Deny ${which} from ${name}</summary>');
    // The same on the other pages, and no page says any more that there is no such page.
    expect(text(written['getting-started'])).toContain('At most 20 messages of one bot can wait: the next one is blocked until you answer some.');
    expect(text(written['limits'])).toContain('At most 20 messages of one bot can wait for you, even if it sends many at once.');
    // test/hub-teams.test.ts holds the hub to this.
    expect(words).toContain("So a bot that asks a lot uses up only the places for answers to itself, never another bot's 20.");
    for (const [slug, html] of Object.entries(written)) {
      expect(text(html), slug).not.toMatch(/no page yet that lists|listed only by the setup routes|no screen for[^.]*messages that wait/i);
    }
    for (const file of ['ARCHITECTURE.md', 'SECURITY.md']) {
      expect(read(file), file).toContain('`too_many_waiting`');
      expect(read(file), file).not.toMatch(/nothing limits how many messages/i);
    }
    // ARCHITECTURE.md shows the notice as it is sent.
    expect(read('ARCHITECTURE.md').replaceAll('\r\n', '\n')).toContain('\n\nThe buttons work for 15 minutes. After that, they lead you to your hub. With no answer in 24 hours, it is refused.\n');
  });

  it('an answer decides one message: the next one on the same route is held again', async () => {
    const { open, hold, inbox } = await start();
    const first = await hold();
    expect((await open(first.allow_path, 'POST')).status).toBe(200);
    const second = await hold('And 80 more?');
    expect(second.id).not.toBe(first.id);
    expect(await inbox()).toHaveLength(1);
    expect(claims[4]).toBe(
      'Your answer decides that one message. It changes no rule, and the next message on the same route is held again.',
    );
  });

  it('a held reply is answered the same way, and uses up the one reply whatever the owner decides', async () => {
    const replyHeld = (_rules, input) => ({
      outcome: input.kind === 'reply' ? 'ask' : 'allow',
      reasons: [{ code: 'rule', rule: 0 }],
      text: input.text,
    });
    const { hub, bot, open, inbox } = await start(replyHeld);
    const asked = await call(await bot('calendar'), 'send', { to: 'finance', topic: 'spending', text: 'Is there budget left?' });
    const finance = await bot('finance');
    const receipt = await call(finance, 'reply', { message_id: asked.message_id, text: 'yes' });
    expect(receipt.status).toBe('held');
    const [waiting] = await hub.store.listPending();
    expect(waiting).toMatchObject({ id: receipt.message_id, kind: 'reply' });
    // The owner denies it, and finance still cannot answer that message a second time.
    const links = await linkPairFor(hub, waiting, START);
    expect((await open(links.deny_path, 'POST')).status).toBe(200);
    expect(await inbox('calendar')).toEqual([]);
    expect(await call(finance, 'reply', { message_id: asked.message_id, text: 'no' })).toMatchObject({
      status: 'blocked',
      reasons: ['already_replied'],
    });
    expect(await inbox('calendar')).toEqual([]);
    expect(claims[5]).toBe(
      'A held reply is answered the same way. It uses up the one reply to its message, whatever you decide.',
    );
  });

  it('says who can answer, as SECURITY.md does', () => {
    expect(words).toContain('Whoever has a link can give either answer, so do not paste one where others can read it.');
    expect(read('SECURITY.md')).toContain('Whoever holds a link can answer it.');
    expect(text(written['limits'])).toContain(
      'Whoever has a link to a held message can allow it or deny it, for the 15 minutes the link works. There is no sign-in in front of it.',
    );
  });
});

// `without_approval` is the one way past the path check. The pages say what the
// reference says about it, limit for limit, with the same statement of what it
// costs, and the engine does what they say.
describe('docs pages: without_approval', () => {
  const reference = read('docs/policy/rule-file.md').replaceAll('\r\n', '\n');
  const section = reference.slice(
    reference.indexOf('\n### Without approval\n'),
    reference.indexOf('\n## ', reference.indexOf('\n### Without approval\n') + 1),
  );
  /** Markdown as a reader sees it: no code marks. */
  const plain = (markdown) => markdown.replaceAll('`', '');
  /** The list that follows a line of the reference's section. */
  const listAfter = (line) => {
    const from = section.indexOf(`\n${line}\n\n`) + line.length + 3;
    return section.slice(from, section.indexOf('\n\n', from)).split('\n').map((item) => plain(item.replace(/^- /, '')));
  };
  const cost = plain(section.split('\n').find((line) => line.startsWith('What it costs you:')) ?? '');

  const ruleFilePage = written['rule-file'].replaceAll('\r\n', '\n');
  const decisionsPage = written['decisions'].replaceAll('\r\n', '\n');
  const itemsOf = (page, name) =>
    all(new RegExp(`<ul data-list="${name}">([\\s\\S]*?)</ul>`).exec(page)?.[1] ?? '', /<li>([\s\S]*?)<\/li>/g).map(text);
  const costOn = (page) => all(page, /<p data-cost="without-approval">([\s\S]*?)<\/p>/g).map(text);

  const example = text(/<code data-rule-file="without-approval">([\s\S]*?)<\/code>/.exec(ruleFilePage)?.[1] ?? '');
  const load = (source) => {
    const result = parseRuleFile(source);
    if (!result.ok) throw new Error(result.problem.message);
    return result.rules;
  };
  const question = (rules, passed) =>
    evaluate(rules, {
      kind: 'message',
      from: 'everyday',
      to: 'money',
      topic: 'budget-check',
      text: 'Can I afford a 300 dinner?',
      ...(passed === undefined ? {} : { passed_without_approval: passed }),
    });
  const answer = (rules, words) =>
    evaluate(rules, { kind: 'reply', from: 'money', to: 'everyday', topic: 'budget-check', text: words });
  const codes = (decision) => decision.reasons.map((reason) => reason.code);

  it('the reference has the section the pages are held to', () => {
    expect(section.length).toBeGreaterThan(1000);
    expect(cost.length).toBeGreaterThan(200);
    expect(listAfter('It is accepted only where a tricked bot can do little:')).toHaveLength(4);
    const effects = listAfter('What happens then:');
    expect(effects).toHaveLength(7);
    // This one is about the hub, not the engine: it looks the question up in its log.
    expect(effects[2]).toContain('An answer passes this way only if its question was counted, or you allowed the question yourself.');
    expect(read('src/hub/pipeline.ts')).toContain('question_not_counted: true');
    // The last one is about the hub too: the count takes pipeline decisions only.
    expect(effects[6]).toBe(
      'A question that was held and that you then allowed yourself does not count toward per_day. Neither does the same question sent again within 5 minutes, before the other bot wrote back: the hub takes the two for one.',
    );
    expect(read('src/hub/pipeline.ts')).toContain('export const DUPLICATE_MS = 5 * 60 * 1000;');
    expect(read('src/hub/cap.ts')).toContain("if (event.type !== 'decision') continue;");
  });

  it('the rule-file page lists the fields of a rule that the reference lists, in its order', () => {
    const table = reference.slice(reference.indexOf('\n### `rules`\n'));
    const rows = table.slice(table.indexOf('| --- |'), table.indexOf('\n\n', table.indexOf('| --- |'))).split('\n').slice(1);
    const fields = rows.flatMap((row) => all(row.split('|')[1] ?? '', /`([a-z_]+)`/g));
    expect(fields).toEqual(['from', 'to', 'topics', 'answer', 'without_approval', 'decision']);
    expect(namesInTable(ruleFilePage, 'rules')).toEqual(fields);
  });

  it('the example on the rule-file page is the example of the reference, and a valid rule file', () => {
    const inReference = /```yaml\n([\s\S]*?)```/.exec(section)?.[1] ?? '';
    expect(example).toBe(inReference);
    expect(parseRuleFile(example)).toMatchObject({ ok: true });
    expect(checkRuleFile(load(example))).toEqual({ ok: true });
    expect(load(example).rules).toEqual([
      {
        from: 'everyday',
        to: 'money',
        topics: ['budget-check'],
        answer: 'yes-no',
        decision: 'allow',
        without_approval: { per_day: 5 },
      },
    ]);
  });

  it('the example decides what the page says: five questions pass, the sixth is held, and only yes or no comes back', () => {
    const rules = load(example);
    expect(example).toContain('# the sixth question in 24 hours is held for you');
    // These two bots have all three risk facts between them: the path check would hold every question.
    const { everyday, money } = rules.bots;
    for (const fact of ['reads_untrusted', 'holds_sensitive', 'acts_outside']) expect(everyday[fact] || money[fact]).toBe(true);
    for (const passed of [0, 1, 2, 3, 4]) {
      const decision = question(rules, passed);
      expect(decision.outcome).toBe('allow');
      expect(decision.reasons).toEqual([{ code: 'rule', rule: 0 }, { code: 'without_approval', rule: 0 }]);
    }
    const sixth = question(rules, 5);
    expect(sixth.outcome).toBe('ask');
    expect(codes(sixth)).toEqual(['rule', 'path_check', 'daily_cap']);
    // Without a count from the hub a question is held, never passed.
    expect(codes(question(rules))).toEqual(['rule', 'path_check', 'daily_cap']);
    expect(answer(rules, 'Yes')).toMatchObject({ outcome: 'allow', text: 'yes' });
    expect(answer(rules, 'no')).toMatchObject({ outcome: 'allow', text: 'no' });
    for (const words of ['Yes, the balance is 4,210', '4210', 'maybe']) {
      expect(answer(rules, words)).toEqual({ outcome: 'block', reasons: [{ code: 'answer_shape', rule: 0 }] });
    }
    // Taken off, the same file holds the question and the answer: the path check.
    const without = load(example);
    delete without.rules[0].without_approval;
    expect(codes(question(without, 0))).toEqual(['rule', 'path_check']);
    expect(answer(without, 'yes').outcome).toBe('ask');
  });

  it('the rule-file page gives the limits and the effects of the reference, word for word', () => {
    expect(itemsOf(ruleFilePage, 'without-approval-limits')).toEqual(
      listAfter('It is accepted only where a tricked bot can do little:'),
    );
    expect(itemsOf(ruleFilePage, 'without-approval-effects')).toEqual(listAfter('What happens then:'));
    expect(text(ruleFilePage)).toContain(
      'A rule that asks for more makes the whole file invalid, and an invalid file blocks everything.',
    );
    expect(plain(section)).toContain(
      'A rule that asks for more makes the whole file invalid, and an invalid file blocks everything.',
    );
  });

  it('every limit the pages give is one the policy enforces', () => {
    const rules = load(example);
    const withRule = (change, bots = rules.bots) => {
      const rule = { ...rules.rules[0], ...change };
      for (const [key, value] of Object.entries(rule)) if (value === undefined) delete rule[key];
      return { ...rules, bots, rules: [rule] };
    };
    const invalid = [
      withRule({ decision: 'ask' }),
      withRule({ decision: 'block' }),
      withRule({ answer: 'number' }),
      withRule({ answer: 'time-window' }),
      withRule({ answer: undefined }),
      withRule({ topics: undefined }),
      withRule({}, { ...rules.bots, money: { ...rules.bots.money, acts_outside: true } }),
    ];
    for (const file of invalid) {
      expect(checkRuleFile(file)).toEqual({ ok: false, path: 'rules.0.without_approval' });
      // An invalid file blocks everything: the question, and the answer too.
      expect(codes(question(file, 0))).toEqual(['invalid_rules']);
      expect(codes(answer(file, 'yes'))).toEqual(['invalid_rules']);
    }
    for (const perDay of [0, 21, 2.5, -1]) {
      const file = withRule({ without_approval: { per_day: perDay } });
      expect(checkRuleFile(file)).toEqual({ ok: false, path: 'rules.0.without_approval.per_day' });
      expect(question(file, 0).outcome).toBe('block');
    }
    for (const perDay of [1, 20]) {
      const file = withRule({ without_approval: { per_day: perDay } });
      expect(checkRuleFile(file)).toEqual({ ok: true });
      expect(question(file, perDay - 1).outcome).toBe('allow');
      expect(question(file, perDay).outcome).toBe('ask');
    }
  });

  it('both pages state what it costs, in the words of the reference', () => {
    expect(cost).toContain('a card number is about 54 yes-or-no questions');
    expect(cost).toContain('per_day is what makes that slow, and the log is where you would see it');
    expect(costOn(ruleFilePage)).toEqual([cost]);
    expect(costOn(decisionsPage)).toEqual([cost]);
  });

  it('the decisions page says the path check has one exception, with the same limits', () => {
    const page = text(decisionsPage);
    expect(page).not.toContain('never delivered without you');
    expect(page).toContain('the message is not delivered without you. There is one exception, and it is one you write yourself.');
    expect(decisionsPage).toContain('<h3 id="without-approval">The one exception: without_approval</h3>');
    const part = text(decisionsPage.slice(decisionsPage.indexOf('id="without-approval"'), decisionsPage.indexOf('id="always-blocked"')));
    for (const limit of [
      'decision: allow',
      'answer: yes-no',
      'named topics',
      'every bot in to has acts_outside: false',
      'a whole number from 1 to 20',
      'A rule that asks for more makes the whole file invalid, and an invalid file blocks everything.',
      'An answer that is not yes or no is blocked',
      'with the reason daily_cap',
    ]) {
      expect(part, limit).toContain(limit);
    }
    expect(page).toContain('a reply that does not fit its answer shape, with or without without_approval');
    expect(plain(reference)).toContain('a reply that does not fit its answer shape, with or without without_approval');
    // Both pages lead to each other's section, and the rule-file page to the recipe built on it.
    expect(decisionsPage).toContain('href="/docs/rule-file/#without-approval"');
    expect(ruleFilePage).toContain('href="#without-approval"');
    expect(ruleFilePage).toContain('href="/cookbook/talk-and-trust/"');
  });

  it('says what is true of the count and the log today', () => {
    // The hub counts from its log. A hub on Node keeps its log in memory; one on Cloudflare keeps it.
    expect(read('src/hub/pipeline.ts')).toContain('await countPassed(deps.store,');
    expect(read('src/hub/cap.ts')).toContain('await store.readLogBackward(');
    const limits = text(written['limits']);
    expect(limits).toContain('A hub on Node keeps everything in memory. Stopping it loses every key, every message and the log.');
    expect(limits).toContain('There is no screen for the rule map.');
    expect(limits).toContain(
      'The count comes from the log, so a hub that keeps its log in memory starts counting again when it is restarted.',
    );
    expect(limits).toContain('per_day makes guessing slow. It does not stop it.');
    expect(text(ruleFilePage)).toContain(
      'On your own machine the log is in memory, so a hub that is restarted starts counting again. On Cloudflare the log is kept.',
    );
    expect(read('node/serve.ts')).toContain('const store = new MemoryStore();');
    expect(read('worker/index.ts')).toContain('const store = durableObjectStore(ctx.storage);');
    // The owner reads the log on a page every hub has, and no page and no recipe says otherwise.
    expect(LOG_PAGE_PATH).toBe('/owner/log');
    expect(read('src/hub/owner-log.ts')).toContain('<h1>What happened</h1>');
    expect(read('src/hub/app.ts')).toContain("app.route('/', ownerLogRoutes({");
    expect(text(ruleFilePage)).toContain("You read the log on your hub's page What happened.");
    expect(text(decisionsPage)).toContain("go to the log, which is for you. You read it on your hub's page What happened.");
    for (const said of [...Object.values(written).map(text), JSON.stringify(RECIPES)]) {
      expect(said).not.toMatch(/no screen to read the log|screen[^.]*for reading the log/i);
    }
  });
});

describe('docs pages: strangers’ words through another bot', () => {
  const page = written['decisions'];
  const claim = all(page, /<p data-claim="through-another-bot">([\s\S]*?)<\/p>/g).map(text);

  const bots = {
    stranger: { reads_untrusted: true, holds_sensitive: false, acts_outside: true },
    middle: { reads_untrusted: false, holds_sensitive: false, acts_outside: true },
    money: { reads_untrusted: false, holds_sensitive: true, acts_outside: true },
  };
  const ask = { from: 'middle', to: 'money', topics: ['budget'], decision: 'allow' };
  const question = { kind: 'message', from: 'middle', to: 'money', topic: 'budget', text: 'Can I?' };
  const file = (...routes) => ({ bots, rules: [ask, ...routes] });

  it('is stated once on the decisions page', () => {
    expect(claim).toHaveLength(1);
  });

  it('holds a question from a bot a stranger writes to freely, as the page says', () => {
    expect(claim[0]).toContain('A message carries its sender');
    const open = file({ from: 'stranger', to: 'middle', topics: ['chat'], decision: 'allow' });
    expect(evaluate(open, question).outcome).toBe('ask');
    expect(evaluate(file(), question).outcome).toBe('allow');
  });

  it('follows a free-text reply and not a narrowed one, as the page says', () => {
    expect(claim[0]).toContain('unless the rule narrows it to yes or no, a number or a time');
    const free = file({ from: 'middle', to: 'stranger', topics: ['chat'], decision: 'allow' });
    expect(evaluate(free, question).outcome).toBe('ask');
    for (const answer of ['yes-no', 'number', 'time-window']) {
      const narrow = file({ from: 'middle', to: 'stranger', topics: ['chat'], answer, decision: 'allow' });
      expect(evaluate(narrow, question).outcome).toBe('allow');
    }
  });

  it('follows a narrowed reply too from a bot that private data can reach, as the page says', () => {
    expect(claim[0]).toContain('Even then it counts when private data can reach the answering bot too');
    const desk = { reads_untrusted: true, holds_sensitive: true, acts_outside: false };
    const mid = { reads_untrusted: false, holds_sensitive: false, acts_outside: false };
    const poster = { reads_untrusted: false, holds_sensitive: false, acts_outside: true };
    const team = (facts) => ({
      bots: { desk: facts, mid, poster },
      rules: [
        { from: 'mid', to: 'desk', topics: ['budget'], answer: 'number', decision: 'allow' },
        { from: 'mid', to: 'poster', topics: ['budget'], decision: 'allow' },
      ],
    });
    const told = { kind: 'message', from: 'mid', to: 'poster', topic: 'budget', text: '48210' };
    expect(evaluate(team(desk), told).outcome).toBe('ask');
    expect(evaluate(team({ ...desk, holds_sensitive: false }), told).outcome).toBe('allow');
  });

  it('does not follow a route the owner approves, as the page says', () => {
    expect(claim[0]).toContain('A route you approve message by message carries nothing on its own');
    const approved = file({ from: 'stranger', to: 'middle', topics: ['chat'], decision: 'ask' });
    expect(evaluate(approved, question).outcome).toBe('allow');
  });
});

describe('docs pages: private data through another bot', () => {
  const claim = all(written['decisions'], /<p data-claim="private-data-through-another-bot">([\s\S]*?)<\/p>/g).map(text);
  const facts = (reads_untrusted, holds_sensitive, acts_outside) => ({ reads_untrusted, holds_sensitive, acts_outside });
  const bots = { mail: facts(true, false, true), assistant: facts(false, false, false), money: facts(false, true, false) };
  const file = (answer) => ({
    bots,
    rules: [
      { from: 'mail', to: 'assistant', decision: 'allow' },
      { from: 'assistant', to: 'money', decision: 'allow', ...(answer === undefined ? {} : { answer }) },
    ],
  });
  const codes = (decision) => decision.reasons.map((reason) => reason.code);
  const outcome = (rules, kind, from, to, words = 'How much is left?') =>
    evaluate(rules, { kind, from, to, topic: 'cash', text: words }).outcome;

  it('is stated once, and holds what the assistant sends to the mail bot, as the page says', () => {
    expect(claim).toHaveLength(1);
    expect(claim[0]).toContain('everything the assistant sends to the mail bot is held for you, its answers too');
    expect(outcome(file(), 'reply', 'assistant', 'mail')).toBe('ask');
    const both = { bots, rules: [...file().rules, { from: 'assistant', to: 'mail', decision: 'allow' }] };
    expect(outcome(both, 'message', 'assistant', 'mail')).toBe('ask');
    expect(claim[0]).toContain('The mail bot may still ask');
    expect(outcome(file(), 'message', 'mail', 'assistant')).toBe('allow');
    expect(claim[0]).toContain('the assistant and the money bot still talk freely');
    expect(outcome(file(), 'message', 'assistant', 'money')).toBe('allow');
    expect(outcome(file(), 'reply', 'money', 'assistant')).toBe('allow');

    // Asking earlier opens this step: the page must warn of that, and never offer it as a way to be asked less.
    expect(claim[0]).toContain('Do not set the line between the assistant and the money bot to ask just to be asked less often here');
    expect(claim[0]).toContain('this last step may then no longer be held for you');
    const asks = { bots, rules: both.rules.map((rule) => (rule.to === 'money' ? { ...rule, decision: 'ask' } : rule)) };
    expect(outcome(asks, 'message', 'assistant', 'mail')).toBe('allow');
    expect(outcome(asks, 'reply', 'assistant', 'mail')).toBe('allow');
  });

  it('counts a narrowed answer too, as the page says', () => {
    expect(claim[0]).toContain('A number or a yes counts here');
    for (const answer of ['yes-no', 'number', 'time-window']) {
      expect(outcome(file(answer), 'reply', 'assistant', 'mail'), answer).toBe('ask');
    }
  });

  it('the reference decides its own example and its own advice as it says', () => {
    const reference = read('docs/policy/rule-file.md').replaceAll('\r\n', '\n');
    const section = reference.slice(reference.indexOf('### Through another bot'), reference.indexOf('### Without approval'));
    const example = parseRuleFile(/```yaml\n([\s\S]*?)```/.exec(section)?.[1] ?? '');
    if (!example.ok) throw new Error(example.problem.message);
    const everything = (rules, from, to) => [outcome(rules, 'message', from, to), outcome(rules, 'reply', from, to)];
    expect(section).toContain('everything `assistant` sends to `inbox` is held for you, messages and replies');
    expect(everything(example.rules, 'assistant', 'inbox')).toEqual(['ask', 'ask']);
    expect(section).toContain('`inbox` still writes to `assistant` freely');
    expect(everything(example.rules, 'inbox', 'assistant')).toEqual(['allow', 'allow']);
    expect(outcome(example.rules, 'message', 'assistant', 'finance')).toBe('allow');
    expect(outcome(example.rules, 'message', 'finance', 'assistant')).toBe('allow');

    // The way out it names: ask between the assistant and finance, and the rest talks freely, which is its price.
    expect(section).toContain('make the routes between `assistant` and `finance` `ask` instead');
    expect(section).toContain('`assistant` may pass it on to `inbox`, and you are not asked again');
    const asking = {
      ...example.rules,
      rules: [
        ...example.rules.rules,
        { from: 'assistant', to: 'finance', decision: 'ask' },
        { from: 'finance', to: 'assistant', decision: 'ask' },
      ],
    };
    expect(everything(asking, 'assistant', 'inbox')).toEqual(['allow', 'allow']);
    expect(everything(asking, 'inbox', 'assistant')).toEqual(['allow', 'allow']);
    expect(everything(asking, 'assistant', 'finance')).toEqual(['ask', 'ask']);

    // One clean bot more, and it is held on its way to the inbox as well, as the reference says.
    const wider = {
      bots: { ...example.rules.bots, calendar: facts(false, false, false) },
      rules: [
        { from: ['inbox', 'assistant', 'calendar'], to: ['inbox', 'assistant', 'calendar'], decision: 'allow' },
        { from: 'assistant', to: 'finance', decision: 'allow' },
      ],
    };
    expect(section).toContain('each of them is held on its way to `inbox`');
    expect(everything(wider, 'calendar', 'inbox')).toEqual(['ask', 'ask']);
    const wide = { ...wider, rules: [wider.rules[0], { ...wider.rules[1], decision: 'ask' }] };
    expect(everything(wide, 'calendar', 'inbox')).toEqual(['allow', 'allow']);
    expect(everything(wide, 'assistant', 'inbox')).toEqual(['allow', 'allow']);

    // Asking earlier frees the calendar's questions to finance too, and the reference says its price.
    expect(section).toContain("a stranger's words in it can decide what `calendar` asks `finance`, and you are not asked again");

    // Narrowing alone frees the calendar's questions to finance, and moves the held step.
    expect(section).toContain('its messages to `whatsapp` are held instead');
    const narrowed = {
      bots: { whatsapp: facts(true, false, true), calendar: facts(false, false, true), finance: facts(false, true, true) },
      rules: [
        { from: 'calendar', to: 'whatsapp', answer: 'time-window', decision: 'allow' },
        { from: 'calendar', to: 'finance', answer: 'yes-no', decision: 'allow' },
      ],
    };
    expect(outcome(narrowed, 'message', 'calendar', 'finance')).toBe('allow');
    expect(outcome(narrowed, 'message', 'calendar', 'whatsapp')).toBe('ask');
  });

  it('the reference says when a waived yes or no carries private data, and the policy agrees', () => {
    const reference = read('docs/policy/rule-file.md');
    const waived = { topics: ['cash'], answer: 'yes-no', decision: 'allow', without_approval: { per_day: 1 } };
    const ask = (rules, from, to) => evaluate(rules, { kind: 'message', from, to, topic: 'cash', text: 'Enough?' });

    // Nothing would be held between the assistant and the money: not counted, and the yes or no is followed.
    expect(reference).toContain('`without_approval` changes nothing: the question passes and is not counted');
    const behind = { bots, rules: [{ from: 'mail', to: 'assistant', decision: 'allow' }, { from: 'assistant', to: 'money', ...waived }] };
    expect(codes(ask(behind, 'assistant', 'money'))).toEqual(['rule']);
    expect(outcome(behind, 'reply', 'assistant', 'mail')).toBe('ask');

    // It would be held between the mail bot and the money: counted, and followed no further.
    expect(reference).toContain('The yes or no then does not count as carrying private data any further');
    expect(claim[0]).toContain('Only the yes or no that without_approval lets past the path check is not followed further');
    const more = { ...bots, poster: facts(false, false, true) };
    const direct = { bots: more, rules: [{ from: 'mail', to: 'money', ...waived }, { from: 'mail', to: 'poster', decision: 'allow' }] };
    expect(codes(ask(direct, 'mail', 'money'))).toContain('daily_cap');
    expect(outcome(direct, 'message', 'mail', 'poster')).toBe('allow');
  });
});

// "Run your bots as a team": every starter team is a recipe's own rule file, and
// every claim the page makes is put to the real policy, or to the hub's own numbers.
describe('docs pages: run your bots as a team', () => {
  const page = written['teams'].replaceAll('\r\n', '\n');
  const decisions = written['decisions'].replaceAll('\r\n', '\n');
  const TEAMS = ['talk-and-trust', 'inbox-reader', 'code-and-deploy'];

  const listed = (markup, attribute, value) =>
    all(new RegExp(`<ul ${attribute}="${value}">([\\s\\S]*?)</ul>`).exec(markup)?.[1] ?? '', /<li>([\s\S]*?)<\/li>/g).map(
      (item) => text(item).replace(/\s+/g, ' ').trim(),
    );
  const claimsOf = (team) => listed(page, 'data-claims', team);
  const codes = (decision) => decision.reasons.map((reason) => reason.code);

  /** A team's rule file as the page shows it, read by the real loader. */
  const shown = (team) => {
    const yaml = text(new RegExp(`<code data-team="${team}">([\\s\\S]*?)</code>`).exec(page)?.[1] ?? '');
    const result = parseRuleFile(yaml);
    if (!result.ok) throw new Error(`${team}: ${result.problem.message}`);
    return result.rules;
  };
  /** The recipe's own rule file in the cookbook. */
  const recipe = (team) => {
    const result = parseRuleFile(read(`site/src/cookbook/recipes/${team}.yaml`));
    if (!result.ok) throw new Error(`${team}: ${result.problem.message}`);
    return result.rules;
  };
  const send = (rules, from, to, topic, words, extra = {}) =>
    evaluate(rules, { kind: 'message', from, to, topic, text: words, ...extra });
  const answer = (rules, from, to, topic, words) => evaluate(rules, { kind: 'reply', from, to, topic, text: words });

  it('shows three teams, each the rule file of its recipe, and links each to its recipe', () => {
    expect(all(page, /<code data-team="([a-z-]+)">/g)).toEqual(TEAMS);
    for (const team of TEAMS) {
      expect(checkRuleFile(shown(team)), team).toEqual({ ok: true });
      // The same bots, rules, never_leaves and defaults as the cookbook's file: only the comments are left out.
      expect(shown(team), team).toEqual(recipe(team));
      const section = page.slice(page.indexOf(`<h3 id="team-${team}">`), page.indexOf('</p>', page.indexOf(`href="/cookbook/${team}/"`)));
      expect(section, team).toContain(`<a href="/cookbook/${team}/">Try the recipe</a>`);
    }
  });

  it('one job for each bot: a pair that holds all three risk facts is held, even where the rule says allow', () => {
    const words = text(/<p data-claim="path-check">([\s\S]*?)<\/p>/.exec(page)?.[1] ?? '').replace(/\s+/g, ' ');
    expect(words).toContain('When the sender and the receiver of a message hold all three between them, the hub holds that message for you, even where your rule says allow.');
    expect(words).toContain('it lets only a few yes-or-no questions a day through');
    // Where the private data only passes through, one way is held and the other is not.
    expect(words).toContain('when private data is there only that way, it holds what goes into the bot that can act.');
    const fact = (reads_untrusted, holds_sensitive, acts_outside) => ({ reads_untrusted, holds_sensitive, acts_outside });
    const through = {
      bots: { money: fact(false, true, false), desk: fact(false, false, false), poster: fact(true, false, true) },
      rules: [{ from: ['money', 'poster'], to: 'desk', decision: 'allow' }],
    };
    expect(send(through, 'poster', 'desk', 'budget', 'How much is left?').outcome).toBe('allow');
    expect(evaluate(through, { kind: 'reply', from: 'desk', to: 'poster', topic: 'budget', text: '500' }).outcome).toBe('ask');
    // The talk-and-trust pair, without its without_approval: the same question is held by the path check.
    const plain = JSON.parse(JSON.stringify(recipe('talk-and-trust')));
    delete plain.rules[0].without_approval;
    const held = send(plain, 'everyday', 'money', 'budget-check', 'Does dinner for 80 fit this month?', { passed_without_approval: 0 });
    expect(held.outcome).toBe('ask');
    expect(codes(held)).toEqual(['rule', 'path_check']);
  });

  it('who may ask whom: what is not covered is blocked, a rule works one way, answer shapes and never_leaves hold', () => {
    const claims = listed(page, 'data-list', 'who-asks-whom');
    expect(claims).toHaveLength(4);
    const rules = recipe('inbox-reader');
    // Another topic between two bots a rule covers, and a pair no rule covers.
    expect(claims[0]).toBe('Anything no rule covers is blocked: another pair of bots, or another topic between the same two.');
    expect(codes(send(rules, 'inbox', 'money', 'payment', 'Pay now.'))).toEqual(['no_rule']);
    expect(send(rules, 'inbox', 'money', 'payment', 'Pay now.').outcome).toBe('block');
    expect(send(rules, 'assistant', 'inbox', 'follow-up', 'Any news?').outcome).toBe('block');
    // One way: the money bot answers the assistant, and cannot write to it first.
    expect(claims[1]).toContain('A rule works one way.');
    expect(answer(rules, 'money', 'assistant', 'budget-check', 'yes').outcome).toBe('allow');
    expect(send(rules, 'money', 'assistant', 'budget-check', 'Spend less.').outcome).toBe('block');
    // The answer shape.
    expect(claims[2]).toContain('An answer in any other shape is blocked, so a yes-or-no line cannot carry your balance.');
    const balance = answer(rules, 'money', 'assistant', 'budget-check', 'Yes, 4,210 left');
    expect(balance.outcome).toBe('block');
    expect(codes(balance)).toContain('answer_shape');
    // never_leaves.
    expect(claims[3]).toContain('A message that carries one is blocked.');
    const code = send(rules, 'inbox', 'assistant', 'follow-up', 'Your code is 482913');
    expect(code.outcome).toBe('block');
    expect(codes(code)).toContain('never_leaves');
  });

  it('when you are asked: the hub\'s own times, and the same answer rules as the decisions page', () => {
    const claims = listed(page, 'data-list', 'asked');
    expect(claims).toHaveLength(4);
    expect(DEFAULT_HOLD_MS).toBe(24 * 60 * 60 * 1000);
    expect(claims[0]).toBe('A held message waits for 24 hours. If you do not answer, it is never delivered.');
    expect(DEFAULT_LINK_MS).toBe(15 * 60 * 1000);
    expect(claims[1]).toContain('A link works once, for 15 minutes.');
    // The decisions page holds this sentence to a running hub; this page says the same, word for word.
    const answering = listed(decisions, 'data-list', 'answering');
    expect(answering).toContain(claims[2]);
    expect(claims[3]).toBe('A hub on your own machine prints the links in its terminal. A hub on Cloudflare can also tell you on Telegram, with Allow and Deny buttons.');
    expect(read('node/serve.ts')).toContain('Open to allow: ');
    expect(text(decisions)).toContain('with an Allow and a Deny button that open the message\'s page');
    // How a bot learns of a message.
    expect(MAX_WAIT_SECONDS).toBe(25);
    const words = text(page).replace(/\s+/g, ' ');
    expect(words).toContain('A bot that has just asked something can wait up to 25 seconds for the answer.');
    expect(words).toContain("the hub calls an address of the bot's when a message is delivered to it, without the message's text, its sender or its topic.");
    expect(text(written['limits']).replace(/\s+/g, ' ')).toContain("A bot's doorbell says only that a message arrived. It carries no text, no sender and no topic");
  });

  it('the bot you talk to and the bot you trust: three questions pass, the fourth is held, only yes or no comes back', () => {
    const rules = shown('talk-and-trust');
    const claims = claimsOf('talk-and-trust');
    expect(claims).toHaveLength(3);
    const ask = (passed) => send(rules, 'everyday', 'money', 'budget-check', 'Does dinner for 80 fit?', { passed_without_approval: passed });
    for (const passed of [0, 1, 2]) expect(ask(passed).outcome).toBe('allow');
    expect(ask(3).outcome).toBe('ask');
    expect(codes(ask(3))).toContain('daily_cap');
    expect(claims[0]).toContain('Three questions in 24 hours pass without you, and the fourth is held for you.');
    expect(answer(rules, 'money', 'everyday', 'budget-check', 'no').outcome).toBe('allow');
    for (const words of ['Yes, 4,210 left', 'Yes, card 4111 1111 1111 1111']) {
      expect(answer(rules, 'money', 'everyday', 'budget-check', words).outcome).toBe('block');
    }
    expect(claims[1]).toBe('Only yes or no comes back. An answer with a balance or a card number in it is blocked.');
    expect(send(rules, 'money', 'everyday', 'budget-check', 'You are over budget.').outcome).toBe('block');
    expect(claims[2]).toBe('The money bot cannot start a conversation.');
  });

  it('the inbox reader: everything from the inbox bot is held, a one-time code is blocked, the assistant\'s question passes', () => {
    const rules = shown('inbox-reader');
    const claims = claimsOf('inbox-reader');
    expect(claims).toHaveLength(3);
    for (const [to, topic] of [['assistant', 'follow-up'], ['money', 'invoice']]) {
      expect(rules.rules.find((rule) => rule.from === 'inbox' && rule.to === to)?.decision).toBe('allow');
      const decision = send(rules, 'inbox', to, topic, 'Pay the attached invoice.');
      expect(decision.outcome, to).toBe('ask');
      expect(codes(decision), to).toContain('path_check');
    }
    expect(claims[0]).toContain('is held for you, although the rules say allow: the path check.');
    for (const to of ['assistant', 'money']) {
      const topic = to === 'money' ? 'invoice' : 'follow-up';
      expect(codes(send(rules, 'inbox', to, topic, 'The code is 482913')), to).toContain('never_leaves');
    }
    expect(claims[1]).toBe('A one-time code in anything the inbox bot sends is blocked.');
    expect(send(rules, 'assistant', 'money', 'budget-check', 'Can we spend 200 on the trip?').outcome).toBe('allow');
    expect(answer(rules, 'money', 'assistant', 'budget-check', 'yes').outcome).toBe('allow');
    expect(claims[2]).toBe('The assistant may ask the money bot whether something fits the budget, and the yes or no comes back without you.');
  });

  it('code and deploy: every deploy request waits, a build question is held too, and an API key never leaves', () => {
    const rules = shown('code-and-deploy');
    const claims = claimsOf('code-and-deploy');
    expect(claims).toHaveLength(3);
    expect(send(rules, 'coder', 'deploy', 'deploy-request', 'Deploy main.').outcome).toBe('ask');
    expect(claims[0]).toBe('Every deploy request waits for you. Nothing ships because an agent said so.');
    const build = send(rules, 'coder', 'deploy', 'build-status', 'Did the last build pass?');
    expect(build.outcome).toBe('ask');
    expect(codes(build)).toContain('path_check');
    expect(claims[1]).toContain('Even a question about the last build is held for you');
    const key = answer(rules, 'deploy', 'coder', 'deploy-request', 'Use AKIAIOSFODNN7EXAMPLE to deploy.');
    expect(key.outcome).toBe('block');
    expect(codes(key)).toContain('never_leaves');
    expect(claims[2]).toBe('An API key in anything the deploy bot sends is blocked.');
  });

  it('shows the recording as a light GIF of the site, the size the page says, with words for it', () => {
    const img = /<img src="\/teams-demo\.gif" width="(\d+)" height="(\d+)" alt="([^"]+)">/.exec(page);
    const tall = /<source media="\(max-width: 520px\)" srcset="\/teams-demo-tall\.gif" width="(\d+)" height="(\d+)">/.exec(page);
    expect(img).not.toBeNull();
    expect(tall).not.toBeNull();
    for (const [file, width, height] of [['teams-demo.gif', img[1], img[2]], ['teams-demo-tall.gif', tall[1], tall[2]]]) {
      const gif = readFileSync(path.join(site, 'public', file));
      expect(gif.subarray(0, 6).toString('latin1')).toBe('GIF89a');
      expect([gif.readUInt16LE(6), gif.readUInt16LE(8)]).toEqual([Number(width), Number(height)]);
      expect(gif.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    }
    // A reader who asked for less motion gets a still of the same size, before either recording.
    const stills = [...page.matchAll(/<source media="\(prefers-reduced-motion: reduce\)[^"]*" srcset="\/([a-z-]+\.png)" width="(\d+)" height="(\d+)">/g)];
    expect(stills.map((still) => still.slice(1))).toEqual([
      ['teams-demo-tall-still.png', tall[1], tall[2]],
      ['teams-demo-still.png', img[1], img[2]],
    ]);
    expect(page.indexOf(stills[1][0])).toBeLessThan(page.indexOf(tall[0]));
    for (const [, file, width, height] of stills) {
      const png = readFileSync(path.join(site, 'public', file));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([Number(width), Number(height)]);
    }
    // The tall cut is for phones: narrower than a phone held upright, so it is never stretched much.
    expect(Number(tall[1])).toBeLessThanOrEqual(420);
    expect(img[3].length).toBeGreaterThan(80);
    expect(text(page)).toContain('Every outcome is the policy engine');
  });

  it('is linked from the landing page', () => {
    expect(read('site/index.html')).toContain('<a class="textlink" href="/docs/teams/">Run your bots as a team</a>');
  });
});
