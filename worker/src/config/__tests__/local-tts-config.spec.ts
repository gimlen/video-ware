import { describe, expect, it } from 'vitest';
import { validationSchema } from '../validation.schema';

describe('standalone local TTS environment validation', () => {
  it('accepts a pinned runtime port, model paths and positive timeouts', () => {
    const { error } = validationSchema.validate({
      LOCAL_TTS_PORT: '38881',
      LOCAL_TTS_GPU_LAYERS: '99',
      LOCAL_TTS_STARTUP_TIMEOUT_MS: '180000',
      LOCAL_TTS_REQUEST_TIMEOUT_MS: '900000',
      LOCAL_TTS_MAX_AUDIO_BYTES: '536870912',
      LOCAL_TTS_MODEL_PATH: 'D:/VideoWare/data/local-tts/models/VoxCPM2.gguf',
    }, { allowUnknown: true });
    expect(error).toBeUndefined();
  });

  it('rejects invalid ports and non-positive limits', () => {
    const invalid = [
      { LOCAL_TTS_PORT: '80' },
      { LOCAL_TTS_PORT: '65536' },
      { LOCAL_TTS_STARTUP_TIMEOUT_MS: '0' },
      { LOCAL_TTS_REQUEST_TIMEOUT_MS: '-1' },
      { LOCAL_TTS_MAX_AUDIO_BYTES: '0' },
      { LOCAL_TTS_GPU_LAYERS: '-2' },
    ];
    for (const value of invalid) {
      const { error } = validationSchema.validate(value, { allowUnknown: true });
      expect(error, JSON.stringify(value)).toBeDefined();
    }
  });

  it('accepts the runtime disabled flag and local backend label', () => {
    const { error } = validationSchema.validate({
      LOCAL_TTS_ENABLED: 'false',
      LOCAL_TTS_BACKEND: 'Vulkan',
    }, { allowUnknown: true });
    expect(error).toBeUndefined();
  });
});