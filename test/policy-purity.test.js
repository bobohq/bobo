// Keeps the module-boundary lint rule honest: if the rule stops catching a
// bad import from src/policy, this test fails and so does CI.

import path from 'node:path';

import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import policyPurity from '../eslint-rules/policy-purity.js';

const root = path.resolve(import.meta.dirname, '..');
const linter = new Linter({ cwd: root });
const config = [
  {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { hub: { rules: { 'policy-purity': policyPurity } } },
    rules: { 'hub/policy-purity': 'error' },
  },
];

function messageIds(code, file) {
  return linter
    .verify(code, config, { filename: path.join(root, file) })
    .map((message) => message.messageId ?? message.message);
}

describe('lint rule: policy purity', () => {
  it.each([
    ["import { a } from '../hub/brand';", 'outside'],
    ["export * from '../store/index';", 'outside'],
    ["export { a } from '../dashboard/index';", 'outside'],
    ["export type T = typeof import('../hub/brand');", 'outside'],
    ["export const f = () => import('../hub/brand');", 'outside'],
    ["import path from 'node:path';", 'external'],
    ["import fs from 'fs';", 'external'],
    ["import { z } from 'zod';", 'external'],
    ["const fs = require('fs');", 'external'],
    ['export const f = (p: string) => import(p);', 'dynamic'],
  ])('rejects %s', (code, expected) => {
    expect(messageIds(code, 'src/policy/example.ts')).toEqual([expected]);
  });

  it('rejects a nested file that climbs out of src/policy', () => {
    const code = "import { a } from '../../hub/brand';";
    expect(messageIds(code, 'src/policy/detectors/example.ts')).toEqual(['outside']);
  });

  it('accepts imports that stay inside src/policy', () => {
    expect(messageIds("import { a } from './rules';", 'src/policy/example.ts')).toEqual([]);
    expect(messageIds("import { a } from '../index';", 'src/policy/detectors/example.ts')).toEqual(
      [],
    );
  });
});
