import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Tests live in test/, not next to the code, so that src/policy can stay
    // free of every npm import, including the test runner.
    include: ['test/**/*.test.{ts,js}'],
  },
});
