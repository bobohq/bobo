// Keeps the second half of policy purity honest: src/policy may not reach for
// a global that does I/O. If the list stops catching one, this test fails.

import path from 'node:path';

import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import { impureGlobals } from '../eslint-rules/policy-globals.js';

const root = path.resolve(import.meta.dirname, '..');
const linter = new Linter({ cwd: root });
const config = [
  {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: { 'no-restricted-globals': ['error', ...impureGlobals] },
  },
];

function ruleIds(code) {
  return linter
    .verify(code, config, { filename: path.join(root, 'src/policy/example.ts') })
    .map((message) => message.ruleId);
}

describe('lint rule: no impure globals in policy', () => {
  it.each([
    "export const f = () => fetch('https://example.com');",
    'export const id = () => crypto.randomUUID();',
    "export const f = () => { console.log('x'); };",
    'export const f = (g: () => void) => setTimeout(g, 1);',
    'export const now = () => performance.now();',
    "export const r = new Request('https://example.com');",
  ])('rejects %s', (code) => {
    expect(ruleIds(code)).toEqual(['no-restricted-globals']);
  });

  it('accepts plain computation', () => {
    expect(ruleIds('export const f = (text: string) => text.trim().toLowerCase();')).toEqual([]);
  });
});
