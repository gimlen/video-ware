import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { AutoActorTtsClient, inspectPcm16Mono48kWav } from './autoactor-tts.client';

function pcm16Mono48kWav(): Buffer {
  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0); // PCM
  format.writeUInt16LE(1, 2); // mono
  format.writeUInt32LE(48_000, 4);
  format.writeUInt32LE(96_000, 8);
  format.writeUInt16LE(2, 12);
  format.writeUInt16LE(16, 14);

  const data = Buffer.from([0x00, 0x00, 0x10, 0x00]);
  const fmtChunk = Buffer.alloc(8 + format.length);
  fmtChunk.write('fmt ', 0, 'ascii');
  fmtChunk.writeUInt32LE(format.length, 4);
  format.copy(fmtChunk, 8);

  const dataChunk = Buffer.alloc(8 + data.length);
  dataChunk.write('data', 0, 'ascii');
  dataChunk.writeUInt32LE(data.length, 4);
  data.copy(dataChunk, 8);

  const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), fmtChunk, dataChunk]);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

function responseHeaders(audio: Buffer, overrides: Record<string, string> = {}) {
  const sha = createHash('sha256').update(audio).digest('hex').toUpperCase();
  return {
    'content-type': 'audio/wav',
    'x-autoactor-contract': 'autoactor.tts.v1',
    'x-autoactor-request-id': 'task-tts-1',
    'x-autoactor-voice-profile-id': 'voice-main',
    'x-autoactor-reference-sha256': 'A'.repeat(64),
    'x-autoactor-audio-sha256': sha,
    'x-autoactor-sample-rate': '48000',
    'x-autoactor-channels': '1',
    'x-autoactor-bit-depth': '16',
    'x-autoactor-duration-seconds': '0.000041666666666666665',
    'x-autoactor-elapsed-seconds': '0.4',
    'x-autoactor-rtf': '9600',
    ...overrides,
  };
}


afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('inspectPcm16Mono48kWav', () => {
  it('accepts PCM16 mono 48 kHz WAV and derives duration from the data chunk', () => {
    expect(inspectPcm16Mono48kWav(pcm16Mono48kWav())).toEqual({
      durationSeconds: 4 / 96_000,
      sampleRateHz: 48_000,
      channels: 1,
      bitDepth: 16,
    });
  });

  it('rejects stereo audio before it can enter Video Ware storage', () => {
    const wav = pcm16Mono48kWav();
    const fmtOffset = wav.indexOf(Buffer.from('fmt ')) + 8;
    wav.writeUInt16LE(2, fmtOffset + 2);
    wav.writeUInt32LE(192_000, fmtOffset + 8);
    wav.writeUInt16LE(4, fmtOffset + 12);

    expect(() => inspectPcm16Mono48kWav(wav)).toThrow(
      'must be uncompressed PCM16 mono at 48000 Hz'
    );
  });

  it('rejects truncated RIFF chunks', () => {
    const wav = pcm16Mono48kWav();
    wav.writeUInt32LE(0xffff_ffff, 40);
    expect(() => inspectPcm16Mono48kWav(wav)).toThrow(
      'truncated WAV chunk'
    );
  });
});

describe('AutoActorTtsClient', () => {
  const config = {
    get: vi.fn((key: string, fallback?: unknown) => {
      const values: Record<string, unknown> = {
        'autoActorTts.enabled': true,
        'autoActorTts.baseUrl': 'http://127.0.0.1:8765',
        'autoActorTts.timeoutMs': 5000,
      };
      return values[key] ?? fallback;
    }),
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    config.get.mockClear();
  });


  it('accepts only a WAV whose response contract, request ID, metadata and SHA match', async () => {
    const audio = pcm16Mono48kWav();
    const fetch = vi.fn().mockResolvedValue(
      new Response(audio, { status: 200, headers: responseHeaders(audio) })
    );
    vi.stubGlobal('fetch', fetch);

    const client = new AutoActorTtsClient(config as any);
    const result = await client.synthesize({
      requestId: 'task-tts-1',
      text: 'Пример текста.',
      voiceProfileId: 'voice-main',
      seed: 11,
    });

    expect(result.audio.equals(audio)).toBe(true);
    expect(result.audioSha256).toBe(
      createHash('sha256').update(audio).digest('hex').toUpperCase()
    );
    expect(fetch).toHaveBeenCalledWith(
      new URL('http://127.0.0.1:8765/api/tts/synthesize'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'X-AutoActor-Request': '1',
          'Content-Type': 'application/json',
        }),
      })
    );
  });

  it('rejects a response that claims a different voice profile', async () => {
    const audio = pcm16Mono48kWav();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(audio, {
          status: 200,
          headers: responseHeaders(audio, {
            'x-autoactor-voice-profile-id': 'another-voice',
          }),
        })
      )
    );

    const client = new AutoActorTtsClient(config as any);
    await expect(
      client.synthesize({
        requestId: 'task-tts-1',
        text: 'Пример текста.',
        voiceProfileId: 'voice-main',
        seed: 11,
      })
    ).rejects.toThrow('voice profile ID does not match');
  });

  it('rejects a response with a mismatched WAV digest', async () => {
    const audio = pcm16Mono48kWav();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(audio, {
          status: 200,
          headers: responseHeaders(audio, { 'x-autoactor-audio-sha256': 'B'.repeat(64) }),
        })
      )
    );

    const client = new AutoActorTtsClient(config as any);
    await expect(
      client.synthesize({
        requestId: 'task-tts-1',
        text: 'Пример текста.',
        voiceProfileId: 'voice-main',
        seed: 11,
      })
    ).rejects.toThrow('SHA-256 does not match');
  });

  it('reuses the stable request ID after a timeout so AutoActor can replay a completed artifact', async () => {
    const audio = pcm16Mono48kWav();
    const fetch = vi.fn().mockRejectedValueOnce(new Error('socket timeout'));
    vi.stubGlobal('fetch', fetch);

    const client = new AutoActorTtsClient(config as any);
    await expect(
      client.synthesize({
        requestId: 'task-tts-1',
        text: 'Пример текста.',
        voiceProfileId: 'voice-main',
        seed: 11,
      })
    ).rejects.toThrow('retry only with the same task ID');

    fetch.mockResolvedValueOnce(
      new Response(audio, { status: 200, headers: responseHeaders(audio) })
    );
    const retried = await client.synthesize({
      requestId: 'task-tts-1',
      text: 'Пример текста.',
      voiceProfileId: 'voice-main',
      seed: 11,
    });
    expect(retried.requestId).toBe('task-tts-1');
    const body = JSON.parse(fetch.mock.calls[1][1].body);
    expect(body.request_id).toBe('task-tts-1');
  });
});


describe('AutoActor HTTP retry classification', () => {
  const config = {
    get: vi.fn((key: string, fallback?: unknown) => {
      const values: Record<string, unknown> = {
        'autoActorTts.enabled': true,
        'autoActorTts.baseUrl': 'http://127.0.0.1:8765',
        'autoActorTts.timeoutMs': 5000,
      };
      return values[key] ?? fallback;
    }),
  };

  it('marks a service-busy response retryable only when AutoActor opts in', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'runtime busy' }), {
          status: 503,
          headers: {
            'content-type': 'application/json',
            'x-autoactor-retryable': 'true',
            'retry-after': '60',
          },
        })
      )
    );
    const client = new AutoActorTtsClient(config as any);

    await expect(
      client.synthesize({
        requestId: 'task-tts-1',
        text: 'Пример текста.',
        voiceProfileId: 'voice-main',
        seed: 11,
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      retryable: true,
    });
  });

  it('keeps permanent HTTP conflicts non-retryable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'request journal conflict' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        })
      )
    );
    const client = new AutoActorTtsClient(config as any);

    await expect(
      client.synthesize({
        requestId: 'task-tts-1',
        text: 'Пример текста.',
        voiceProfileId: 'voice-main',
        seed: 11,
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      retryable: false,
    });
  });

  it('preserves unknown-outcome transport failures as retryable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('socket timeout')));
    const client = new AutoActorTtsClient(config as any);

    await expect(
      client.synthesize({
        requestId: 'task-tts-1',
        text: 'Пример текста.',
        voiceProfileId: 'voice-main',
        seed: 11,
      })
    ).rejects.toMatchObject({
      statusCode: undefined,
      retryable: true,
    });
  });


  it('does not retry HTTP 503 unless AutoActor explicitly marks it retryable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'runtime unavailable' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        })
      )
    );
    const client = new AutoActorTtsClient(config as any);

    await expect(
      client.synthesize({
        requestId: 'task-tts-1',
        text: 'Пример текста.',
        voiceProfileId: 'voice-main',
        seed: 11,
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      retryable: false,
    });
  });
});
