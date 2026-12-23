// What a "Deploy to Cloudflare" button reads from this repository, once it
// is public: the secrets to ask for come from .dev.vars.example, and what
// the page says about each comes from the "cloudflare" field of
// package.json. The two lists must be the same, each must be a secret the
// Worker reads, and none may ever be a plain var in wrangler.jsonc.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const read = (file) => readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8');

const example = read('.dev.vars.example');
const asked = [...example.matchAll(/^([A-Z_]+)=/gm)].map((match) => match[1]);
const described = JSON.parse(read('package.json')).cloudflare.bindings;

describe('deploy configuration', () => {
  it('describes exactly the secrets .dev.vars.example lists', () => {
    expect(asked).toEqual(['SETUP_TOKEN', 'APPROVAL_SECRET']);
    expect(Object.keys(described)).toEqual(asked);
  });

  it('names only secrets the Worker reads, and never as a plain var', () => {
    const env = read('worker/index.ts');
    const wrangler = read('wrangler.jsonc');
    for (const name of asked) {
      expect(env, name).toContain(`  ${name}?: string;`);
    }
    expect(wrangler).not.toMatch(/"vars"\s*:/);
  });

  it('says how long each value must be, as the hub counts it, and where setup goes on', () => {
    expect(read('src/hub/setup.ts')).toContain('export const MIN_SETUP_TOKEN_LENGTH = 32;');
    for (const name of asked) {
      expect(described[name].description, name).toContain('32 or more random characters');
    }
    const link = /\(https:\/\/bobo\.fyi\/docs\/getting-started\/#([a-z-]+)\)/.exec(described.SETUP_TOKEN.description);
    expect(link).not.toBeNull();
    // The number stands in a ring of its own, so the heading is read as text.
    const heading = new RegExp(`<h3 id="${link?.[1] ?? ''}">(.*?)</h3>`).exec(read('site/docs/getting-started/index.html'))?.[1];
    expect(heading?.replace(/<[^>]+>/g, '')).toBe('3. Add your passkey');
  });

  it('keeps placeholders that leave setup off when nobody changes them', () => {
    for (const name of asked) {
      const value = new RegExp(`^${name}=(.*)$`, 'm').exec(example)?.[1] ?? '';
      expect(value.length, name).toBeLessThan(32);
    }
  });
});
