// The code blocks of a docs page, written by the build.
//
// A page says what a block is on its <pre>, and nothing more:
//
//   <pre tabindex="0" data-code="sh"><code>npm ci</code></pre>
//   <pre tabindex="0" data-code="json" data-name="~/.cursor/mcp.json"><code>...</code></pre>
//
// The build gives it a bar with its name, and colours it (highlight.ts). The
// same command for two shells goes side by side in a group:
//
//   <div class="shells">
//   <pre tabindex="0" data-code="sh"><code>...</code></pre>
//   <pre tabindex="0" data-code="powershell"><code>...</code></pre>
//   </div>
//
// Without script the group is what it looks like here: two blocks, each with
// the name of its shell. shells.ts turns it into tabs, and code-blocks.ts adds
// the copy button.

import { highlight, LANGUAGES, type Language } from './highlight.ts';
import { escapeHtml, textOf } from './markup.ts';

/** What the bar says when the page gives no data-name. `text` has no name of its own: the page must give one. */
const NAMES: Partial<Record<Language, string>> = {
  sh: 'Terminal',
  powershell: 'Windows PowerShell',
  yaml: 'Rule file',
  typescript: 'TypeScript',
  python: 'Python',
};

/** What the two blocks of a group are called. They are the names of the tabs. */
const SHELL_NAMES: Partial<Record<Language, string>> = { sh: 'macOS and Linux', powershell: 'Windows PowerShell' };

const isLanguage = (value: string | undefined): value is Language =>
  (LANGUAGES as readonly (string | undefined)[]).includes(value);

const PRE = /<pre\b([^>]*)>(<code\b[^>]*>)([\s\S]*?)<\/code><\/pre>/g;
const GROUP = /<div class="shells">([\s\S]*?)<\/div>/g;

const attribute = (attributes: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1];

const block = (attributes: string, open: string, inner: string, names: Partial<Record<Language, string>>): string => {
  const language = attribute(attributes, 'data-code');
  if (!isLanguage(language)) {
    throw new Error(`a code block must say what it is, as data-code on its <pre>, one of: ${LANGUAGES.join(', ')}. This one does not: ${textOf(inner).slice(0, 60)}`);
  }
  const written = attribute(attributes, 'data-name');
  const name = written === undefined ? names[language] : textOf(written);
  if (name === undefined) throw new Error(`a block of ${language} needs a data-name: ${textOf(inner).slice(0, 60)}`);
  const code = highlight(textOf(inner).replaceAll('\r\n', '\n'), language);
  return `<div class="code" data-code="${language}">
<p class="code-bar"><span class="code-name">${escapeHtml(name)}</span></p>
<pre tabindex="0">${open}${code}</code></pre>
</div>`;
};

const blocks = (html: string, names: Partial<Record<Language, string>>): string =>
  html.replace(PRE, (_pre, attributes: string, open: string, inner: string) => block(attributes, open, inner, names));

const group = (inner: string): string => {
  const shells = [...inner.matchAll(PRE)].map(([, attributes = '']) => attribute(attributes, 'data-code'));
  if (shells.join() !== 'sh,powershell') {
    throw new Error(`a group of shells holds one sh block and then one powershell block, not: ${shells.join(', ')}`);
  }
  return `<div class="shells">${blocks(inner, SHELL_NAMES)}</div>`;
};

/** A page with every code block named and coloured. The text of each block stays exactly the same. */
export const withCode = (html: string): string => {
  // Between two groups, and before and after them, are the blocks that stand alone.
  let page = '';
  let from = 0;
  for (const found of html.matchAll(GROUP)) {
    page += blocks(html.slice(from, found.index), NAMES) + group(found[1] ?? '');
    from = found.index + found[0].length;
  }
  return page + blocks(html.slice(from), NAMES);
};
