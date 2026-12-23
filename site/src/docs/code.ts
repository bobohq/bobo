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
// A block that is explained number by number names the lines that carry a
// number, as data-notes="7 11 16". The styles draw each number, so it is no
// part of the text and is never copied.
//
// Without script the group is what it looks like here: two blocks, each with
// the name of its shell. shells.ts turns it into tabs, and code-blocks.ts adds
// the copy button, except to data-code="output": what the hub prints is to be read.

import { highlight, LANGUAGES, type Language } from './highlight.ts';
import { escapeHtml, textOf } from './markup.ts';

/** What the bar says when the page gives no data-name. `text` and `output` have no name of their own: the page must give one. */
const NAMES: Partial<Record<Language, string>> = {
  sh: 'Terminal',
  powershell: 'Windows PowerShell',
  yaml: 'Rule file',
  typescript: 'TypeScript',
  python: 'Python',
};

/** What the two blocks of a group are called. The tabs have shorter names (shells.ts). */
const SHELL_NAMES: Partial<Record<Language, string>> = { sh: 'macOS and Linux', powershell: 'Windows PowerShell' };

const isLanguage = (value: string | undefined): value is Language =>
  (LANGUAGES as readonly (string | undefined)[]).includes(value);

const PRE = /<pre\b([^>]*)>(<code\b[^>]*>)([\s\S]*?)<\/code><\/pre>/g;
const GROUP = /<div class="shells">([\s\S]*?)<\/div>/g;

const attribute = (attributes: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1];

/** Puts the numbers 1, 2, 3 and on at the lines a page names, counting from 1. */
const withNotes = (code: string, notes: string | undefined): string => {
  if (notes === undefined) return code;
  const at = notes.split(' ').map(Number);
  let line = 0;
  let placed = 0;
  const noted = code.replace(/<span class="line"/g, (open) => {
    line += 1;
    const note = at.indexOf(line) + 1;
    if (note === 0) return open;
    placed += 1;
    return `${open} data-note="${String(note)}"`;
  });
  if (placed !== at.length) throw new Error(`data-notes="${notes}" names a line the block does not have`);
  return noted;
};

const block = (attributes: string, open: string, inner: string, names: Partial<Record<Language, string>>): string => {
  const language = attribute(attributes, 'data-code');
  if (!isLanguage(language)) {
    throw new Error(`a code block must say what it is, as data-code on its <pre>, one of: ${LANGUAGES.join(', ')}. This one does not: ${textOf(inner).slice(0, 60)}`);
  }
  const written = attribute(attributes, 'data-name');
  const name = written === undefined ? names[language] : textOf(written);
  if (name === undefined) throw new Error(`a block of ${language} needs a data-name: ${textOf(inner).slice(0, 60)}`);
  const code = withNotes(highlight(textOf(inner).replaceAll('\r\n', '\n'), language), attribute(attributes, 'data-notes'));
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
