// The getting-started page, read as its reader reads it: the commands it says
// to type and the output it says will appear. The checks in this folder take
// both from here, so what they test is the page.

import { readFileSync } from 'node:fs';
import path from 'node:path';

export const root = path.resolve(import.meta.dirname, '../..');
export const page = readFileSync(path.join(root, 'site/docs/getting-started/index.html'), 'utf8');

const plain = (markup) =>
  markup
    .replace(/<[^>]+>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');

const blocks = [...page.matchAll(/<pre tabindex="0" data-code="([a-z]+)"[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/g)].map((match) => ({
  kind: match[1],
  text: plain(match[2]),
}));
const taken = new Set();

/** The block of one kind that is `words`, or else the one that holds them. There must be exactly one. */
export function block(kind, words) {
  const ofKind = blocks.filter((each) => each.kind === kind).map((each) => each.text);
  const found = ofKind.includes(words) ? [words] : ofKind.filter((text) => text.includes(words));
  if (found.length !== 1) {
    throw new Error(`the page has ${found.length} ${kind} blocks with "${words}", and this check needs one`);
  }
  taken.add(found[0]);
  return found[0];
}

/**
 * The blocks of commands that a reader with this shell would type and `block`
 * never gave. A block for sh stands for every shell, unless one for PowerShell follows it.
 */
export const notTaken = (kind) =>
  blocks
    .filter((each, at) => each.kind === kind || (each.kind === 'sh' && blocks[at + 1]?.kind !== 'powershell'))
    .map((each) => each.text)
    .filter((text) => !taken.has(text));

/**
 * The lines the page shows that did not appear. A number or a time stands
 * for any other, and a word cut short with "…" for any word: the page shortens keys.
 */
export function notSeen(shown, printed) {
  const has = (line) => {
    const pattern = line
      .trim()
      .split(/(\S*…|\d+m?s?|\s+)/)
      .map((part) => {
        if (/^\d+m?s?$/.test(part)) return '\\d+m?s?';
        if (part.endsWith('…')) return '\\S+';
        if (/^\s+$/.test(part)) return '\\s+';
        return part.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
      })
      .join('');
    return new RegExp(pattern).test(printed);
  };
  return shown.split('\n').filter((line) => line.trim() !== '' && !has(line));
}
