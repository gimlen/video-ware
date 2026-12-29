import { describe, expect, it } from 'vitest';
import { validationSchema } from '../validation.schema';

describe('local AutoActor TTS environment validation', () => {
  it('accepts a positive decimal timeout value', () => {
    const { error } = validationSchema.validate(
      { AUTOACTOR_TTS_TIMEOUT_MS: '1000000' },
      { allowUnknown: true }
    );
    expect(error).toBeUndefined();
  });

  it('rejects zero and non-decimal timeout values', () => {
    for (const value of ['0', '-1', 'fast', '1.5']) {
      const { error } = validationSchema.validate(
        { AUTOACTOR_TTS_TIMEOUT_MS: value },
        { allowUnknown: true }
      );
      expect(error, value).toBeDefined();
    }
  });

  it('requires a sufficiently long token when one is configured', () => {
    const { error } = validationSchema.validate(
      { AUTOACTOR_TTS_API_TOKEN: 'short' },
      { allowUnknown: true }
    );
    expect(error).toBeDefined();
  });
});
