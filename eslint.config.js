import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

import { impureGlobals } from './eslint-rules/policy-globals.js';
import policyPurity from './eslint-rules/policy-purity.js';

export default defineConfig(
  globalIgnores(['node_modules/', 'dist/', 'site/dist/', 'coverage/', '.claude/', '.wrangler/']),
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // Module boundary: policy is pure. See eslint-rules/policy-purity.js.
    files: ['src/policy/**'],
    plugins: { hub: { rules: { 'policy-purity': policyPurity } } },
    rules: {
      'hub/policy-purity': 'error',
      // See eslint-rules/policy-globals.js.
      'no-restricted-globals': ['error', ...impureGlobals],
    },
  },
);
