// The site's page, as written: nothing in it needs a looser content security
// policy, nothing loads from another origin, and the claims stay honest.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { COOKBOOK_PATH, RECIPES, recipePath } from '../site/src/cookbook/recipes';
import { DOCS_HOME, DOCS_PAGES, docsPath } from '../site/src/docs/pages';
import { withLaunch } from '../site/src/launch';
import { PRODUCT_NAME } from '../src/hub/brand';

const site = path.resolve(import.meta.dirname, '..', 'site');
const html = readFileSync(path.join(site, 'index.html'), 'utf8');
const stylesDir = path.join(site, 'src', 'styles');
const styles = readdirSync(stylesDir).map((file) => readFileSync(path.join(stylesDir, file), 'utf8'));

/** The words a visitor reads in a piece of markup. */
const wordsIn = (markup) =>
  markup
    .replace(/<svg[\s\S]*?<\/svg>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

describe('site page: strict content security policy', () => {
  it('has no inline style', () => {
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
  });

  it('has no inline script and no inline event handler', () => {
    const scripts = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
    expect(scripts).toEqual(['<script type="module" src="/src/main.ts"></script>']);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
  });

  it('loads nothing from another origin', () => {
    expect(html).not.toMatch(/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i);
    for (const css of styles) {
      expect(css).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//i);
      expect(css).not.toMatch(/@import/i);
    }
  });
});

describe('site page: honest claims', () => {
  it('uses the product name, in lowercase, and not the old working name', () => {
    expect(PRODUCT_NAME).toBe('bobo');
    expect(html).not.toMatch(/chaperone/i);
    expect(html).not.toMatch(/\bBobo\b|\bBOBO\b/);
  });

  // What each of these is, a button that says when it opens or a link, is decided in one
  // place, site/src/launch.ts. test/site-launch.test.js checks both states.
  it('writes no button or link of its own for what waits for the launch', () => {
    for (const label of ['GitHub', 'Deploy yours', 'Read the code', 'Read the threat model']) {
      expect(html, label).not.toMatch(new RegExp(`<(?:button|a)\\b[^>]*>${label}</(?:button|a)>`));
    }
    for (const slot of ['github', 'hero', 'foot', 'status']) expect(html).toContain(`<!-- launch:${slot} -->`);
    expect(html.match(/<!-- launch:hero -->/g)).toHaveLength(1);
  });

  // The times come from the team's own timed walk of the getting-started page: the commands
  // were timed, the reading and pasting estimated. The page says so next to the times, says
  // once at the end that nobody outside the team has used it, and promises nothing faster.
  it('says where the times come from, next to the times and in the footer', () => {
    expect(html).toContain('<h2>About 15 minutes to your own hub. Once.</h2>');
    expect(html).toContain('The times come from our own walk through the getting-started page');
    expect(html).toContain('the commands ran in under two minutes, and the reading and pasting we estimated.');
    expect(html).toContain('aria-label="About how long each part took in our own walk-through, from getting the code"');
    const footer = html.slice(html.indexOf('<footer'));
    expect(footer).toContain('bobo is new: nobody outside the team has used it yet, so the times and the examples on this page are our own.');
    expect(html).not.toMatch(/Three minutes|targets?, not measured|<b>(?:0:30|3:00|10:00)<\/b>/);
  });

  // The setup needs a computer once, and the phone does the rest: as far as the getting-started page says, no further.
  it('says up front what needs a computer and what the phone does, as the getting-started page does', () => {
    const start = html.slice(html.indexOf('id="start"'), html.indexOf('id="limits"'));
    expect(start).toContain('You need a computer once, to set it up');
    expect(start).toContain('with Telegram, the messages that wait for you');
    const gettingStarted = readFileSync(path.join(site, 'docs', 'getting-started', 'index.html'), 'utf8');
    expect(gettingStarted).toContain('You need a computer once, to set it up.');
    expect(gettingStarted).toContain('Your phone can do the rest');
    expect(gettingStarted).toContain('each held message gets a notice there with Allow and Deny buttons');
  });

  // The docs pages themselves are checked in test/site-docs.test.js.
  // Whether an anchor on a docs page exists is checked there too, on the built pages.
  it('has no link that leaves the site: only its own anchors, the docs pages and anchors on them, and the cookbook pages', () => {
    const links = [...html.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map((match) => match[1]);
    expect(links.length).toBeGreaterThan(0);
    const docs = DOCS_PAGES.map((page) => docsPath(page.slug));
    const cookbook = [COOKBOOK_PATH, ...RECIPES.map((recipe) => recipePath(recipe.slug))];
    const homes = [DOCS_HOME.path, ...cookbook];
    for (const href of links) {
      const [pathname, anchor] = href.split('#');
      if (docs.includes(pathname)) expect(anchor ?? 'none', href).toMatch(/^[a-z0-9-]+$/);
      else if (!homes.includes(href)) expect(href).toMatch(/^#[a-z0-9-]+$/);
    }
  });
});

// The tracks behind the headline are decoration. They show no decision: no stamp, no words,
// nothing a screen reader reads. Every outcome on the page comes from the playground.
describe('site page: the scene behind the headline', () => {
  const scene = html.slice(html.indexOf('<div class="hero-scene"'), html.indexOf('<h1>'));

  it('is hidden from assistive technology and holds no words and no stamp', () => {
    expect(scene).toMatch(/^<div class="hero-scene" aria-hidden="true">/);
    expect(scene.replace(/<[^>]+>/g, '').trim()).toBe('');
    expect(scene).not.toMatch(/stamp|Passed|Held|Refused/);
  });
});

describe('site page: few words', () => {
  // The budget is 40 words above the fold. Counted: everything before the
  // playground, which is the top bar, the headline, the lede and the buttons.
  // Not counted: the playground itself, whose labels are the thing shown.
  // Counted with the buttons written in, before the launch and after it.
  it.each(['pre-launch', 'launched'])('has at most 40 words before the playground, %s', (state) => {
    const page = withLaunch(html, state);
    const before = page.slice(page.indexOf('<body>'), page.indexOf('<div class="panel" id="demo">'));
    expect(before.length).toBeGreaterThan(0);
    expect(wordsIn(before).length).toBeGreaterThan(30);
    expect(wordsIn(before).length).toBeLessThanOrEqual(40);
  });
});
