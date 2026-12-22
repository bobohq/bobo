// The landing page's works-with strip and its example use cases.
//
// The strip shows other companies' products, so it is held tightly: a product
// is shown as connecting today only if the getting-started page has its
// snippet, a product that cannot connect yet is never a link, every mark is a
// file of this site with a written source, and the line that says no
// partnership is implied stays. The use cases are examples and say so: each
// card's rule is loaded by the real loader and its claim is put to the real
// policy, and nothing on the page is a review, because there are none.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

import { BOT_NAMES, DEMO } from '../site/src/playground/demo';
import { parseRuleFile } from '../src/hub/index';
import { checkRuleFile, evaluate } from '../src/policy/index';

const root = path.resolve(import.meta.dirname, '..');
const site = path.join(root, 'site');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

const landing = read('site/index.html');
const gettingStarted = read('site/docs/getting-started/index.html');
const limits = read('site/docs/limits/index.html');
const marksCss = read('site/src/styles/marks.css');
const marksReadme = read('site/src/marks/README.md');
const markFiles = readdirSync(path.join(site, 'src', 'marks')).filter((file) => file !== 'README.md');

const ENDPOINT = 'http://127.0.0.1:8787/mcp';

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

const text = (markup) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim();

const all = (markup, pattern) => [...markup.matchAll(pattern)].map((match) => match[1]);

/** The markup of the element that carries an id, up to the text that ends it. */
const between = (markup, from, to) => {
  const start = markup.indexOf(from);
  expect(start, from).toBeGreaterThan(-1);
  const end = markup.indexOf(to, start);
  expect(end, to).toBeGreaterThan(start);
  return markup.slice(start, end);
};

const section = between(landing, '<section class="sec wrap" id="works-with">', '</section>');
const today = between(section, '<ul class="works" id="works-today"', '</ul>');
const soon = between(section, '<div class="works-soon" id="works-soon">', '</div>');

/** The items of a row: where each leads, which mark it shows, and the name a visitor reads. */
const itemsIn = (row) =>
  all(row, /<li>([\s\S]*?)<\/li>/g).map((item) => ({
    href: /<a\b[^>]*\shref="([^"]*)"/.exec(item)?.[1],
    mark: /class="mark mark-([a-z0-9-]+)"/.exec(item)?.[1],
    name: text(item),
  }));

/** The snippets of the getting-started page, by product. */
const snippets = Object.fromEntries(
  [...gettingStarted.matchAll(/<code data-connect="([^"]+)">([\s\S]*?)<\/code>/g)].map((match) => [
    match[1],
    text(match[2]),
  ]),
);

describe('works-with strip: what connects today', () => {
  const items = itemsIn(today);

  it('sits after the playground and the reason to care, and says once what MCP is', () => {
    expect(landing.indexOf('id="why"')).toBeGreaterThan(landing.indexOf('id="demo"'));
    expect(landing.indexOf('id="works-with"')).toBeGreaterThan(landing.indexOf('id="why"'));
    expect(section).toContain('<h2>The apps you chat with, and the agents that connect today.</h2>');
    expect(text(section)).toContain('bobo speaks MCP, the open standard AI apps use to plug in tools.');
    // Above the playground the page does not lean on the word.
    expect(landing.slice(0, landing.indexOf('id="demo"'))).not.toMatch(/\bMCP\b/);
  });

  it('shows each product with its mark and its name, and links it to its own snippet', () => {
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.name, item.href).not.toBe('');
      expect(item.mark, item.name).toBeDefined();
      expect(item.href, item.name).toMatch(/^\/docs\/getting-started\/#connect-[a-z0-9-]+$/);
    }
    expect(new Set(items.map((item) => item.href)).size).toBe(items.length);
  });

  it('shows a product only if the getting-started page says how it connects: the address, and a key in a header', () => {
    for (const item of items) {
      const slug = item.href.split('#connect-')[1];
      const heading = new RegExp(`<h3 id="connect-${slug}">([^<]+)</h3>`).exec(gettingStarted)?.[1];
      expect(heading, item.name).toBe(item.name);
      const snippet = snippets[slug];
      expect(snippet, item.name).toBeDefined();
      expect(snippet, item.name).toContain(ENDPOINT);
      // The key travels as a bearer token: written out, or named by the variable that holds it.
      expect(snippet, item.name).toMatch(/Bearer (?:<key>|\$\{(?:env:)?BOBO_KEY\})|bearer_token_env_var = "BOBO_KEY"/);
    }
  });

  it('shows every product the getting-started page has a snippet for', () => {
    const headings = all(gettingStarted, /<h3 id="connect-([a-z0-9-]+)">/g);
    const products = headings.filter((slug) => slug !== 'sdk' && slug !== 'later');
    expect(items.map((item) => item.href.split('#connect-')[1])).toEqual(products);
  });

  it('links the line about agent SDKs to their snippets', () => {
    expect(section).toContain('href="/docs/getting-started/#connect-sdk"');
    expect(gettingStarted).toContain('<h3 id="connect-sdk">');
    for (const sdk of ['Claude Agent SDK', 'OpenAI Agents SDK', 'LangChain']) {
      expect(text(section), sdk).toContain(sdk);
      expect(text(gettingStarted), sdk).toContain(sdk);
    }
    for (const slug of ['claude-agent-sdk', 'openai-agents-sdk', 'langchain']) {
      expect(snippets[slug], slug).toContain(ENDPOINT);
      expect(snippets[slug], slug).toContain('BOBO_KEY');
    }
  });

  it('says where the hub runs, and that the list follows each product\'s documentation', () => {
    const words = text(section);
    expect(words).toContain('by its own documentation');
    expect(words).toContain('on your own machine or in your own Cloudflare account');
    expect(words).not.toContain('Today the hub runs on your own machine');
    expect(text(gettingStarted)).toContain('We have not yet tried every one of them against bobo.');
  });
});

describe('works-with strip: what cannot connect yet', () => {
  const items = itemsIn(soon);

  // The apps a phone-first owner chats with come first, and say plainly that they are not tried.
  it('is a row of its own, before the working row, labelled as not tried yet', () => {
    expect(section.indexOf('id="works-soon"')).toBeLessThan(section.indexOf('id="works-today"'));
    expect(soon).toContain('<h3>Everyday apps: not tried yet</h3>');
    // Why they need a hub on the internet, what two of them sign in with, and that none has been tried.
    expect(text(soon)).toContain('they can reach only a hub on the internet, such as one in your own Cloudflare account');
    expect(text(soon)).toContain('The Claude apps and ChatGPT sign in with OAuth, which a hub on Cloudflare offers.');
    expect(text(soon)).toContain('None of them has been tried against bobo yet, so none is listed as working.');
    // A hub in your own Cloudflare account is built, so the row does not wait for a hosted one.
    expect(text(soon)).not.toMatch(/no hosted hub|cannot connect today/);
  });

  it('names the same products as the docs page, each once', () => {
    expect(items.map((item) => item.name)).toEqual(['Claude apps', 'ChatGPT', 'Grok']);
    const heading = text(between(gettingStarted, '<h3 id="connect-later">', '</h3>'));
    expect(heading).toBe('Not tried yet: the Claude apps, ChatGPT and Grok');
  });

  it('never links a product that cannot connect, and never shows it in the working row', () => {
    expect(items.length).toBeGreaterThan(0);
    expect(soon).not.toMatch(/<a\b/);
    // Names only: a mark stands for a product that connects today, and an empty slot would read as a missing picture.
    expect(soon).not.toMatch(/class="mark\b|mark-slot/);
    const working = itemsIn(today).map((item) => item.name);
    for (const item of items) {
      expect(item.name).not.toBe('');
      expect(working).not.toContain(item.name);
    }
  });

  it('matches the docs: no snippet for these, and OAuth and hosted deploy are listed as not built', () => {
    const later = between(gettingStarted, '<h3 id="connect-later">', '<h2 id="tools">');
    expect(later).not.toMatch(/<pre\b/);
    // The same words as the row on the landing page.
    expect(text(later)).toContain('they can reach only a hub on the internet, such as one in your own Cloudflare account');
    expect(text(later)).toContain('The Claude apps and ChatGPT sign in with OAuth, which a hub on Cloudflare offers.');
    expect(text(later)).toContain('None of them has been tried against bobo yet, so none is listed as working.');
    expect(text(later)).not.toMatch(/no hosted hub|cannot connect today/);
    const notBuilt = text(between(limits, '<h2 id="not-built">', '</ul>'));
    expect(notBuilt).toContain('Sign-in with OAuth on your own machine.');
    expect(notBuilt).toContain('Hosted deploy.');
  });
});

describe('works-with strip: other companies\' marks', () => {
  const used = new Set(all(landing, /class="mark mark-([a-z0-9-]+)"/g));

  it('keeps the line that says no partnership is implied, inside the strip', () => {
    expect(text(section)).toContain(
      "These are other companies' products and marks, shown only to say what bobo connects to. No partnership or endorsement is implied.",
    );
  });

  it('claims no partnership, endorsement or official status anywhere on the page', () => {
    const words = text(landing);
    expect(words).not.toMatch(/\bpartner(?:s|ed)?\b|\bofficial(?:ly)?\b|\bcertified\b|\bendorsed\b|\btrusted by\b|\bused by\b|\bbacked by\b/i);
    expect(words.match(/partnership|endorsement/g)).toEqual(['partnership', 'endorsement']);
  });

  it('has a rule in marks.css for every mark the page shows, and shows every mark that has a rule', () => {
    const ruled = new Set(all(marksCss, /\.mark-([a-z0-9-]+)\{[^}]*url\(/g));
    expect([...used].sort()).toEqual([...ruled].sort());
  });

  it('takes every mark from a file in site/src/marks, and uses every file there', () => {
    const urls = all(marksCss, /url\("([^"]+)"\)/g);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).toMatch(/^\.\.\/marks\/[a-z0-9-]+\.svg$/);
    const drawn = new Set(urls.map((url) => url.slice('../marks/'.length)));
    expect([...drawn].sort()).toEqual([...markFiles].sort());
  });

  it('writes down where each file came from, and lists no file that is not there', () => {
    const listed = all(marksReadme, /^\| `([^`]+)` \|/gm);
    expect([...listed].sort()).toEqual([...markFiles].sort());
    for (const row of marksReadme.split('\n').filter((line) => line.startsWith('| `'))) {
      const cells = row.split('|').map((cell) => cell.trim());
      // File, whose mark it is, where it came from, and when.
      expect(cells.slice(1, 5).every((cell) => cell.length > 3), row).toBe(true);
    }
  });

  it('bundles plain pictures: no script, no link and nothing loaded from elsewhere inside a mark', () => {
    for (const file of markFiles) {
      const svg = read(`site/src/marks/${file}`);
      expect(svg, file).toMatch(/^<svg\b|^<\?xml/);
      expect(svg, file).not.toMatch(/<script|<foreignObject|<image|<use|<a\b|<animate|<set\b|\son[a-z]+=|href=|url\(\s*["']?(?!#)/i);
    }
  });

  it('serves every mark from this site: the build writes each file, and the stylesheet names no other origin', () => {
    const emitted = [...built.keys()];
    for (const file of markFiles) {
      const stem = file.replace(/\.svg$/, '');
      expect(emitted.some((name) => name.startsWith(`assets/${stem}-`) && name.endsWith('.svg')), file).toBe(true);
    }
    const sheets = emitted.filter((name) => name.endsWith('.css'));
    expect(sheets.length).toBeGreaterThan(0);
    for (const name of sheets) {
      const css = built.get(name);
      expect(css, name).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//i);
      expect(css, name).not.toMatch(/url\(\s*["']?data:/i);
    }
  });
});

describe('use cases: examples, not reviews', () => {
  const examples = between(landing, '<section class="sec wrap" id="examples">', '</section>');
  const cards = [...examples.matchAll(/<article class="case" data-case="([a-z-]+)">([\s\S]*?)<\/article>/g)].map(
    (match) => ({ id: match[1], markup: match[2] }),
  );

  const FACTS = {
    reads_untrusted: 'reads strangers',
    holds_sensitive: 'holds secrets',
    acts_outside: 'acts for you',
  };

  const botsOf = (card) =>
    [...card.markup.matchAll(/<li data-bot="([a-z0-9-]+)" data-facts="([a-z_ ]*)">([^<]+)<span>([^<]*)<\/span><\/li>/g)].map(
      (match) => ({ id: match[1], facts: match[2].split(' ').filter(Boolean), name: match[3], label: match[4] }),
    );

  const ruleOf = (card) => text(/<pre class="case-rule"[^>]*><code>([\s\S]*?)<\/code><\/pre>/.exec(card.markup)?.[1] ?? '');

  /** The card as a rule file: its bots with the facts it shows, and its one rule, as written. */
  const ruleFileOf = (card) => {
    const rule = /<pre class="case-rule"[^>]*><code>([\s\S]*?)<\/code><\/pre>/.exec(card.markup)?.[1] ?? '';
    const bots = botsOf(card).map((bot) => {
      const facts = Object.keys(FACTS).map((fact) => `${fact}: ${bot.facts.includes(fact)}`);
      return `  ${bot.id}: { ${facts.join(', ')} }`;
    });
    return `bots:\n${bots.join('\n')}\n\nrules:\n${rule
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n')}\n`;
  };

  const load = (card) => {
    const result = parseRuleFile(ruleFileOf(card));
    if (!result.ok) throw new Error(`${card.id}: ${result.problem.message}`);
    return result.rules;
  };

  const card = (id) => {
    const found = cards.find((each) => each.id === id);
    if (!found) throw new Error(`no card ${id}`);
    return found;
  };

  const codes = (decision) => decision.reasons.map((reason) => reason.code);

  it('says plainly that these are examples and that there are no reviews', () => {
    expect(examples).toContain('<h2>How this could look.</h2>');
    // The intro says it once for every card, and the footer says once that nobody outside the team has used bobo.
    expect(text(examples).startsWith('How this could look. Two examples we wrote.')).toBe(true);
    expect(text(landing.slice(landing.indexOf('<footer')))).toContain('nobody outside the team has used it yet');
    // Two cards. The bot you talk to and the bot you trust is the playground itself, and the rest are in the cookbook.
    expect(cards.map((each) => each.id)).toEqual(['inbox-reader', 'household']);
    expect(examples).toContain('href="/cookbook/"');
  });

  it('ships no quote, no name of a person or company, no rating and no count of users', () => {
    expect(landing).not.toMatch(/<blockquote|<q\b|<cite|case-quote|case-by|<figure|<img\b/i);
    const words = text(landing);
    expect(words).not.toMatch(/[★☆⭐]|\bstars?\b|\brat(?:ed|ing)s?\b|\btestimonials?\b|\bwhat (?:users|people|customers) say\b/i);
    expect(words).not.toMatch(/\b\d[\d,.]*\+?\s*(?:k\b|users|teams|customers|companies|developers|downloads|installs)/i);
    expect(words).not.toMatch(/[“”]/);
  });

  it('names at least two bots on each card, with the risk facts the card shows', () => {
    for (const each of cards) {
      const bots = botsOf(each);
      expect(bots.length, each.id).toBeGreaterThanOrEqual(2);
      for (const bot of bots) {
        expect(bot.facts.length, `${each.id} ${bot.id}`).toBeGreaterThan(0);
        expect(bot.label, `${each.id} ${bot.id}`).toBe(bot.facts.map((fact) => FACTS[fact]).join(', '));
      }
    }
  });

  it('shows one rule on each card, and the loader and the policy accept it with the card\'s bots', () => {
    for (const each of cards) {
      expect(ruleOf(each).match(/- from:/g), each.id).toHaveLength(1);
      const rules = load(each);
      expect(rules.rules, each.id).toHaveLength(1);
      expect(checkRuleFile(rules), each.id).toEqual({ ok: true });
      const ids = botsOf(each).map((bot) => bot.id);
      expect(ids, each.id).toContain(rules.rules[0].from);
      expect(ids, each.id).toContain(rules.rules[0].to);
    }
  });

  // The card for this pair left the page: the playground leads with it, and "Safe alone. Risky together." says the same. Its claims are asked of the playground's own rules.
  it('the bot you talk to and the bot you trust: three questions a day pass without the owner, the fourth is held, only yes or no can come back, and any other answer is blocked', () => {
    const rules = DEMO.rules;
    expect(rules.rules[0]).toMatchObject({ decision: 'allow', without_approval: { per_day: 3 } });
    expect(rules.bots.money.acts_outside).toBe(false);
    const ask = { kind: 'message', from: 'everyday', to: 'money', topic: 'budget-check', text: 'Does dinner for 80 fit this month?' };
    // The count is the hub's: how many such questions passed in the last 24 hours.
    for (const passed of [0, 1, 2]) {
      const decision = evaluate(rules, { ...ask, passed_without_approval: passed });
      expect(decision.outcome).toBe('allow');
      expect(codes(decision)).toEqual(['rule', 'without_approval']);
    }
    const fourth = evaluate(rules, { ...ask, passed_without_approval: 3 });
    expect(fourth.outcome).toBe('ask');
    expect(codes(fourth)).toEqual(['rule', 'path_check', 'daily_cap']);
    // With no count the question never passes on a guess.
    expect(evaluate(rules, ask).outcome).toBe('ask');
    const answer = (words) => evaluate(rules, { kind: 'reply', from: 'money', to: 'everyday', topic: 'budget-check', text: words });
    expect(answer('yes')).toMatchObject({ outcome: 'allow', text: 'yes' });
    expect(answer('no')).toMatchObject({ outcome: 'allow', text: 'no' });
    const long = answer('Yes, the balance is 4,210 and the card is 4111 1111 1111 1111');
    expect(long.outcome).toBe('block');
    expect(codes(long)).toContain('answer_shape');
  });

  it('inbox reader: the rule says allow, and the message is held anyway by the path check', () => {
    const rules = load(card('inbox-reader'));
    expect(rules.rules[0].decision).toBe('allow');
    const decision = evaluate(rules, { kind: 'message', from: 'inbox', to: 'money', topic: 'invoice', text: 'Pay the attached invoice.' });
    expect(decision.outcome).toBe('ask');
    expect(codes(decision)).toContain('path_check');
  });

  it('household: the shopping list passes, and any other topic is blocked', () => {
    const rules = load(card('household'));
    const send = (topic) => evaluate(rules, { kind: 'message', from: 'family-chat', to: 'shopping', topic, text: 'Add oat milk.' });
    expect(send('shopping-list').outcome).toBe('allow');
    expect(send('payment').outcome).toBe('block');
    expect(codes(send('payment'))).toContain('no_rule');
  });

  // The planned first-run screens are not built, so the front page does not draw them. The limits page names them in words.
  it('draws no screen that is not built, and the limits page names the guided setup as not built', () => {
    expect(landing).not.toMatch(/id="screens"|class="screen"|fake-btn|Planned, not built yet/);
    const limits = read('site/docs/limits/index.html');
    const notBuilt = text(limits.slice(limits.indexOf('<h2 id="not-built">'), limits.indexOf('<h2 id="tested">')));
    expect(notBuilt).toContain('A guided setup.');
    expect(notBuilt).not.toContain('The front page shows');
  });

  it('says once, in the reason to care, how a held message is answered and when nothing tells the owner', () => {
    const answering = 'You answer a held message through a link the hub gives you, to allow it or to deny it. A hub on Cloudflare can tell you on Telegram that a message waits; on your own machine, you have to look.';
    expect(text(landing.slice(landing.indexOf('id="why"'), landing.indexOf('id="works-with"')))).toContain(answering);
    expect(text(landing).split(answering)).toHaveLength(2);
    expect(text(examples)).not.toContain('not built yet');
    expect(text(read('site/docs/decisions/index.html'))).toContain('You answer a held message through a link.');
    expect(examples).toContain('href="/docs/decisions/"');
  });
});

// "Safe alone. Risky together." shows the same two bots the map leads with.
describe('landing page: the pair of bots, straight after the playground', () => {
  const why = landing.slice(landing.indexOf('id="why"'), landing.indexOf('id="works-with"'));
  const LAMPS = { 'Reads strangers': 'reads_untrusted', 'Holds secrets': 'holds_sensitive', 'Acts for you': 'acts_outside' };
  const plates = [...why.matchAll(/<div class="plate">\s*<h3>([^<]+)<\/h3>\s*<ul class="lamps">([\s\S]*?)<\/ul>/g)].map(
    ([, name, lamps]) => ({
      name,
      lamps: Object.fromEntries(
        [...lamps.matchAll(/<li( class="on")?>([^<]+)<\/li>/g)].map(([, on, label]) => [LAMPS[label], on !== undefined]),
      ),
    }),
  );

  it('lights for each bot the risk facts the map gives it', () => {
    expect(plates.map((plate) => plate.name)).toEqual([BOT_NAMES.everyday, BOT_NAMES.money]);
    expect(plates[0].lamps).toEqual(DEMO.rules.bots.everyday);
    expect(plates[1].lamps).toEqual(DEMO.rules.bots.money);
  });

  it('has no bot with all three, and a pair with all three', () => {
    for (const plate of plates) expect(Object.values(plate.lamps).filter(Boolean).length).toBeLessThan(3);
    for (const fact of Object.values(LAMPS)) expect(plates.some((plate) => plate.lamps[fact]), fact).toBe(true);
    expect(read('site/src/sections.ts')).toContain("apart: 'Neither bot has all three risk facts. Neither can leak on its own.'");
  });

  it('says what the map does with that pair: held, unless a rule lets a few yes-or-no questions a day through', () => {
    const words = text(why);
    expect(words).toContain(
      'a message on that path is held for you, unless you write a rule that lets a few yes-or-no questions a day through',
    );
    expect(words).toContain('only yes or no can come back');
    expect(words).toContain('You answer a held message through a link the hub gives you, to allow it or to deny it. A hub on Cloudflare can tell you on Telegram that a message waits; on your own machine, you have to look.');
    // The map's lead rule is that rule, and without it the same question is held.
    const [lead] = DEMO.rules.rules;
    expect(lead).toMatchObject({ from: 'everyday', to: 'money', answer: 'yes-no', decision: 'allow', without_approval: { per_day: 3 } });
    const ask = { kind: 'message', from: 'everyday', to: 'money', topic: 'budget-check', text: 'Does dinner for 80 fit this month?' };
    expect(evaluate(DEMO.rules, { ...ask, passed_without_approval: 0 }).outcome).toBe('allow');
    const plain = JSON.parse(JSON.stringify(DEMO.rules));
    for (const rule of plain.rules) delete rule.without_approval;
    expect(checkRuleFile(plain)).toEqual({ ok: true });
    const held = evaluate(plain, { ...ask, passed_without_approval: 0 });
    expect(held.outcome).toBe('ask');
    expect(held.reasons.map((reason) => reason.code)).toEqual(['rule', 'path_check']);
  });
});
