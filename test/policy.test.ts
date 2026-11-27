import { describe, expect, it } from 'vitest';

import { POLICY_VERSION } from '../src/policy/index';

describe('policy', () => {
  it('exports the rule model version', () => {
    expect(POLICY_VERSION).toBe(1);
  });
});
