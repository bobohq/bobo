// The docs pages of the site. Every page is built the way `npm run site:build`
// builds it, and the built page is what gets checked: it has the strict content
// policy, a title and one h1, the shared top bar, list of pages and footer, and
// links that lead somewhere. What the pages say is held to the code: the rule
// file they show is loaded by the real loader, and the decisions they describe
// are the ones the real policy makes.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

import { DOCS_PAGES, docsFile, docsPath } from '../site/src/docs/pages';
import { withoutLaunchLinks } from './site-launch-links';
import { parseRuleFile } from '../src/hub/index';
import { checkRuleFile, evaluate } from '../src/policy/index';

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
    const folders = readdirSync(path.join(site, 'docs')).sort();
    expect(DOCS_PAGES.map((page) => page.slug).sort()).toEqual(folders);
  });

  it('has the four pages, in reading order', () => {
    expect(DOCS_PAGES.map((page) => page.slug)).toEqual([
      'getting-started',
      'rule-file',
      'decisions',
      'limits',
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

  it('has the shared top bar, list of pages and footer', () => {
    const page = builtPage(slug);
    expect(page.match(/<header class="top wrap">/g)).toHaveLength(1);
    expect(page.match(/<footer class="foot docs-foot wrap">/g)).toHaveLength(1);
    const nav = page.slice(page.indexOf('<nav class="docs-nav"'), page.indexOf('</nav>', page.indexOf('<nav class="docs-nav"')));
    expect(all(nav, /<a href="([^"]+)"/g)).toEqual(DOCS_PAGES.map((each) => docsPath(each.slug)));
    expect(all(nav, /<a href="([^"]+)" aria-current="page">/g)).toEqual([docsPath(slug)]);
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
      expect(built.has(fileAt(pathname)), href).toBe(true);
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

  it('has one list of pages, apart from the mark on the page being read', () => {
    const lists = new Set(
      DOCS_PAGES.map((page) =>
        part(page.slug, '<nav class="docs-nav"', '</nav>').replace(' aria-current="page"', ''),
      ),
    );
    expect(lists.size).toBe(1);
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
    expect(nav).toContain(`<a href="${docsPath('getting-started')}" class="hide-s">Getting started</a>`);
    expect(nav).toContain(`<a href="${docsPath('limits')}">Limits</a>`);
  });
});

describe('docs pages: honest about what exists', () => {
  it('getting started says how to run the hub today, and that hosted deploy is not available', () => {
    const page = text(written['getting-started']);
    expect(page).toContain('Hosted deploy is not available yet.');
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

  it('getting started lists the tools the hub registers, all of them', () => {
    const registered = all(read('src/hub/mcp.ts'), /server\.registerTool\(\s*'([a-z_]+)'/g);
    expect(registered.length).toBeGreaterThan(0);
    expect(namesInTable(written['getting-started'], 'tools')).toEqual(registered);
  });

  it('the decisions page says that approving a held message is not built', () => {
    const page = text(written['decisions']);
    expect(page).toContain('Approving a held message is not built yet.');
    expect(page).toContain('Today a held message stays held and is never delivered.');
    expect(text(written['rule-file'])).toContain('today a message under ask stays held');
  });

  it('the limits page names everything SECURITY.md says is not built', () => {
    const security = read('SECURITY.md');
    expect(security).toContain(
      'Not built yet: OAuth, rate limits, approvals, doorbells, the dashboard and the attack suite.',
    );
    const page = text(written['limits']);
    const notBuilt = page.slice(page.indexOf('What is not built yet'), page.indexOf('What is built and tested today'));
    for (const missing of ['OAuth', 'Rate limits', 'Approvals', 'Doorbells', 'A dashboard', 'The attack suite', 'Hosted deploy']) {
      expect(notBuilt).toContain(missing);
    }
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
    expect(outcome('message', 'calendar', 'finance', 'budget-check', 'Is there budget left?')).toBe('allow');
    expect(outcome('reply', 'finance', 'calendar', 'budget-check', 'yes')).toBe('allow');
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
    expect(listAfter('What happens then:')).toHaveLength(5);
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
    // The hub counts from its log, and the hub that runs today keeps its log in memory.
    expect(read('src/hub/pipeline.ts')).toContain('await deps.store.readLog()');
    const limits = text(written['limits']);
    expect(limits).toContain('A running hub keeps everything in memory. Stopping it loses every key, every message and the log.');
    expect(limits).toContain('There is no screen for the rule map, for approvals or for reading the log.');
    expect(limits).toContain(
      'The count comes from the log, so a hub that keeps its log in memory starts counting again when it is restarted.',
    );
    expect(limits).toContain('per_day makes guessing slow. It does not stop it.');
    expect(text(ruleFilePage)).toContain(
      'There is no screen to read the log yet. And the count is taken from the log, which a running hub keeps in memory: a hub that is restarted starts counting again.',
    );
  });
});
