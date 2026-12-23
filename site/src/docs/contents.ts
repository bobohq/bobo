// "On this page": the list of a page's sections, written by the build from the
// page's own h2 and h3 headings, so it cannot drift from them and needs no
// script. on-this-page.ts marks the section being read.

import { escapeHtml, textOf } from './markup.ts';

export interface Heading {
  id: string;
  text: string;
  level: 2 | 3;
}

/** The headings of a page that have an id, in order. */
export const headingsOf = (html: string): Heading[] =>
  [...html.matchAll(/<h([23])\b[^>]*?\sid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g)].map(([, level, id = '', inner = '']) => ({
    id,
    text: textOf(inner).trim(),
    level: level === '2' ? 2 : 3,
  }));

const link = ({ id, text }: Heading): string => `<a href="#${id}">${escapeHtml(text)}</a>`;

/** The headings as a list, with each h3 under the h2 it belongs to. */
export const contentsList = (headings: readonly Heading[]): string => {
  const sections: { head: Heading; parts: Heading[] }[] = [];
  for (const heading of headings) {
    const section = sections.at(-1);
    if (heading.level === 2 || section === undefined) sections.push({ head: heading, parts: [] });
    else section.parts.push(heading);
  }
  const items = sections.map(({ head, parts }) => {
    if (parts.length === 0) return `  <li>${link(head)}</li>`;
    return `  <li>${link(head)}
    <ul>
${parts.map((part) => `      <li>${link(part)}</li>`).join('\n')}
    </ul>
  </li>`;
  });
  return `<ul>\n${items.join('\n')}\n</ul>`;
};
