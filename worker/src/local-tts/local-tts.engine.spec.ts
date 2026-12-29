import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalTtsEngineService, inspectLocalTtsWav } from './local-tts.engine';
import { LocalTtsEngineError } from './local-tts.errors';
import type { LocalTtsRuntimeService } from './local-tts.runtime';
import type { ConfigService } from '@nestjs/config';

function makePcm16Mono48kWav(): Buffer {
  const dataBytes = 4;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48_000, 24);
  wav.writeUInt32LE(96_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataBytes, 40);
  wav.writeInt16LE(0, 44);
  wav.writeInt16LE(0, 46);
  return wav;
}

describe('LocalTtsEngineService', () => {
  let dataDir: string;
  let wav: Buffer;
  let engine: LocalTtsEngineService;
  const runtime = { ensureReady: vi.fn(), backend: 'Vulkan' };
  const mockFetch = vi.fn();
  const payload = {
    text: 'A short local narration.',
    voiceProfileId: 'clear-narrator',
    seed: 42,
    instruction: 'Calm delivery',
    generationParameters: { steps: 10, cfg: 2, temperature: 1 },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    runtime.backend = 'Vulkan';
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'video-ware-local-tts-'));
    wav = makePcm16Mono48kWav();
    runtime.ensureReady.mockResolvedValue(new URL('http://127.0.0.1:38881'));
    mockFetch.mockResolvedValue(new Response(wav, {
      status: 200,
      headers: { 'Content-Type': 'audio/wav', 'Content-Length': String(wav.length) },
    }));
    vi.stubGlobal('fetch', mockFetch);
    const config = {
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === 'localTts.dataDir') return dataDir;
        if (key === 'localTts.modelRevision') return 'model-rev-test';
        if (key === 'localTts.maxAudioBytes') return 1024 * 1024;
        if (key === 'localTts.requestTimeoutMs') return 10_000;
        if (key === 'localTts.backend') return 'Vulkan';
        return fallback;
      }),
    };
    engine = new LocalTtsEngineService(
      runtime as unknown as LocalTtsRuntimeService,
      config as unknown as ConfigService
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('inspects actual PCM16 mono 48 kHz WAV metadata', () => {
    expect(inspectLocalTtsWav(wav)).toEqual({
      durationSeconds: 4 / 48_000,
      sampleRateHz: 48_000,
      channels: 1,
      bitDepth: 16,
    });
  });

  it('rejects a WAV whose byte rate does not match its PCM format', () => {
    const invalid = Buffer.from(wav);
    invalid.writeUInt32LE(1, 28);
    expect(() => inspectLocalTtsWav(invalid)).toThrow('consistent block alignment and byte rate');
  });

  it('rejects a WAV whose block alignment does not match its channel and sample format', () => {
    const invalid = Buffer.from(wav);
    invalid.writeUInt16LE(4, 32);
    expect(() => inspectLocalTtsWav(invalid)).toThrow('consistent block alignment and byte rate');
  });

  it('rejects trailing bytes outside the declared RIFF container', () => {
    const invalid = Buffer.concat([wav, Buffer.from([0])]);
    expect(() => inspectLocalTtsWav(invalid)).toThrow('truncated or trailing-data RIFF/WAVE');
  });

  it('rejects a WAV with unsupported sample metadata', () => {
    const stereo = Buffer.from(wav);
    stereo.writeUInt16LE(2, 22);
    expect(() => inspectLocalTtsWav(stereo)).toThrow('PCM16 mono at 48000 Hz');
  });

  it('generates once and replays a verified completed artifact for the same Task ID', async () => {
    const first = await engine.synthesize('task-tts-1', payload);
    // A replay after worker restart does not necessarily have an active
    // runtime instance from which to read backend metadata. It must use the
    // completed journal's backend provenance.
    runtime.backend = 'unknown';
    const second = await engine.synthesize('task-tts-1', payload);
    expect(first.audioSha256).toMatch(/^[0-9A-F]{64}$/);
    expect(second.audioSha256).toBe(first.audioSha256);
    expect(second.audio.equals(wav)).toBe(true);
    expect(first.backend).toBe('Vulkan');
    expect(second.backend).toBe('Vulkan');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(runtime.ensureReady).toHaveBeenCalledTimes(1);
    const requestBody = JSON.parse(String(mockFetch.mock.calls[0][1].body));
    expect(requestBody).toMatchObject({
      input: expect.stringContaining('(A clear, steady, natural narrator'),
      seed: 42,
      response_format: 'wav',
      stream: false,
      flow_steps: 10,
      cfg_scale: 2,
      temperature: 1,
    });
    const journal = JSON.parse(await readFile(path.join(dataDir, 'journal', 'task-tts-1.json'), 'utf8'));
    expect(journal.state).toBe('completed');
    expect(journal.audioSha256).toBe(first.audioSha256);
    expect(journal.backend).toBe('Vulkan');
    const artifact = await readFile(path.join(dataDir, 'artifacts', 'task-tts-1.wav'));
    expect(artifact.equals(wav)).toBe(true);
  });

  it('refuses to journal a new request when the runtime backend is not verified', async () => {
    runtime.backend = 'unknown';
    await expect(engine.synthesize('task-tts-backend-unknown', payload)).rejects.toThrow(
      'did not report its verified inference backend'
    );
    expect(mockFetch).not.toHaveBeenCalled();
    await expect(
      readFile(path.join(dataDir, 'journal', 'task-tts-backend-unknown.json'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('sends an approved speaker reference as multipart audio and journals its SHA-256', async () => {
    const referenceBytes = Buffer.from([
      0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00,
    ]);
    const referenceSha256 = createHash('sha256')
      .update(referenceBytes)
      .digest('hex')
      .toUpperCase();
    const reference = {
      mediaId: 'media-reference-1',
      fileName: 'speaker-reference.mp3',
      mimeType: 'audio/mpeg' as const,
      audio: referenceBytes,
      sha256: referenceSha256,
      durationSeconds: 8,
    };

    const result = await engine.synthesize(
      'task-tts-reference',
      { ...payload, referenceMediaId: reference.mediaId },
      reference
    );

    const request = mockFetch.mock.calls[0][1];
    expect(request.headers).toEqual({ Accept: 'audio/wav' });
    expect(request.body).toBeInstanceOf(FormData);
    const form = request.body as FormData;
    expect(form.get('input')).toBe(
      '(Calm delivery)A short local narration.'
    );
    expect(form.get('seed')).toBe('42');
    const speakerFile = form.get('speaker_ref') as File;
    expect(speakerFile.name).toBe('speaker-reference.mp3');
    expect(speakerFile.type).toBe('audio/mpeg');
    expect(Buffer.from(await speakerFile.arrayBuffer())).toEqual(referenceBytes);

    const journal = JSON.parse(
      await readFile(
        path.join(dataDir, 'journal', 'task-tts-reference.json'),
        'utf8'
      )
    );
    expect(journal.referenceMediaId).toBe(reference.mediaId);
    expect(journal.referenceSha256).toBe(referenceSha256);
    expect(result.referenceMediaId).toBe(reference.mediaId);
    expect(result.referenceSha256).toBe(referenceSha256);
  });

  it('replays a completed Task without reopening a deleted speaker reference', async () => {
    const referenceBytes = Buffer.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0]);
    const referenceSha256 = createHash('sha256')
      .update(referenceBytes)
      .digest('hex')
      .toUpperCase();
    const reference = {
      mediaId: 'media-reference-deleted',
      fileName: 'speaker-reference.mp3',
      mimeType: 'audio/mpeg' as const,
      audio: referenceBytes,
      sha256: referenceSha256,
      durationSeconds: 8,
    };
    const taskPayload = {
      ...payload,
      referenceMediaId: reference.mediaId,
    };

    const first = await engine.synthesize(
      'task-tts-reference-deleted',
      taskPayload,
      reference
    );
    const referenceResolver = vi.fn(async () => {
      throw new Error('The original workspace Media was removed after generation.');
    });

    const replay = await engine.synthesize(
      'task-tts-reference-deleted',
      taskPayload,
      referenceResolver
    );

    expect(referenceResolver).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(replay.audio).toEqual(first.audio);
    expect(replay.audioSha256).toBe(first.audioSha256);
    expect(replay.referenceMediaId).toBe(reference.mediaId);
    expect(replay.referenceSha256).toBe(referenceSha256);
  });

  it('binds a Task ID to the exact speaker reference bytes and rejects changed reference audio', async () => {
    const firstBytes = Buffer.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0]);
    const secondBytes = Buffer.from([0x49, 0x44, 0x33, 0x05, 0, 0, 0, 0]);
    const makeReference = (audio: Buffer) => ({
      mediaId: 'media-reference-1',
      fileName: 'speaker-reference.mp3',
      mimeType: 'audio/mpeg' as const,
      audio,
      sha256: createHash('sha256').update(audio).digest('hex').toUpperCase(),
      durationSeconds: 8,
    });

    await engine.synthesize(
      'task-tts-reference-fingerprint',
      { ...payload, referenceMediaId: 'media-reference-1' },
      makeReference(firstBytes)
    );

    await expect(
      engine.synthesize(
        'task-tts-reference-fingerprint',
        { ...payload, referenceMediaId: 'media-reference-1' },
        makeReference(secondBytes)
      )
    ).rejects.toThrow('already bound to different synthesis inputs');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('sends a FLAC speaker reference with its detected audio MIME type', async () => {
    const referenceBytes = Buffer.from([
      0x66, 0x4c, 0x61, 0x43, 0x00, 0x00, 0x00, 0x00,
    ]);
    const referenceSha256 = createHash('sha256')
      .update(referenceBytes)
      .digest('hex')
      .toUpperCase();

    await engine.synthesize(
      'task-tts-flac-reference',
      { ...payload, referenceMediaId: 'media-flac-reference' },
      {
        mediaId: 'media-flac-reference',
        fileName: 'speaker-reference.flac',
        mimeType: 'audio/flac',
        audio: referenceBytes,
        sha256: referenceSha256,
        durationSeconds: 8,
      }
    );

    const form = mockFetch.mock.calls[0][1].body as FormData;
    const speakerFile = form.get('speaker_ref') as File;
    expect(speakerFile.name).toBe('speaker-reference.flac');
    expect(speakerFile.type).toBe('audio/flac');
    expect(Buffer.from(await speakerFile.arrayBuffer())).toEqual(referenceBytes);
  });

  it('rejects a speaker reference whose bytes do not match its supplied SHA-256', async () => {
    await expect(
      engine.synthesize(
        'task-tts-reference-hash',
        { ...payload, referenceMediaId: 'media-reference-1' },
        {
          mediaId: 'media-reference-1',
          fileName: 'speaker-reference.mp3',
          mimeType: 'audio/mpeg',
          audio: Buffer.from([0x49, 0x44, 0x33, 0x00]),
          sha256: '0'.repeat(64),
          durationSeconds: 5,
        }
      )
    ).rejects.toThrow('SHA-256 does not match');
    expect(runtime.ensureReady).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('requires the worker to supply a reference for a Task payload that selects one', async () => {
    await expect(
      engine.synthesize('task-tts-reference-missing', {
        ...payload,
        referenceMediaId: 'media-reference-1',
      })
    ).rejects.toThrow('could not be loaded from this workspace');
    expect(runtime.ensureReady).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects reuse of a Task ID with a changed payload without making another request', async () => {
    await engine.synthesize('task-tts-2', payload);
    await expect(engine.synthesize('task-tts-2', { ...payload, text: 'Changed request.' }))
      .rejects.toThrow('already bound to different synthesis inputs');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('blocks a journal whose task ID does not match its filename', async () => {
    await engine.synthesize('task-tts-journal-identity', payload);
    const journalPath = path.join(
      dataDir,
      'journal',
      'task-tts-journal-identity.json'
    );
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
      taskId: string;
    };
    journal.taskId = 'task-tts-other';
    await writeFile(journalPath, JSON.stringify(journal, null, 2));

    await expect(
      engine.synthesize('task-tts-journal-identity', payload)
    ).rejects.toMatchObject({
      outcomeUnknown: true,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('journals an unknown outcome and refuses automatic regeneration on retry', async () => {
    mockFetch.mockRejectedValueOnce(new Error('connection reset'));
    await expect(engine.synthesize('task-tts-3', payload)).rejects.toMatchObject({
      outcomeUnknown: true,
      retryable: false,
    });
    const journalPath = path.join(dataDir, 'journal', 'task-tts-3.json');
    const failedAttempt = JSON.parse(await readFile(journalPath, 'utf8'));
    expect(failedAttempt.state).toBe('unknown');
    mockFetch.mockResolvedValue(new Response(wav, { headers: { 'Content-Type': 'audio/wav' } }));
    await expect(engine.synthesize('task-tts-3', payload)).rejects.toThrow('Automatic regeneration is blocked');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('blocks automatic retry when persisting an unknown journal outcome also fails', async () => {
    mockFetch.mockRejectedValueOnce(new Error('connection reset'));

    const journalWriter = engine as unknown as {
      writeJournal: (filePath: string, record: unknown) => Promise<void>;
    };
    const originalWriteJournal = journalWriter.writeJournal.bind(engine);
    const writeSpy = vi.spyOn(journalWriter, 'writeJournal');
    writeSpy
      .mockImplementationOnce((filePath, record) =>
        originalWriteJournal(filePath, record)
      )
      .mockRejectedValueOnce(new Error('disk full'));

    await expect(engine.synthesize('task-tts-journal-write-failed', payload))
      .rejects.toMatchObject({
        outcomeUnknown: true,
        retryable: false,
      });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    writeSpy.mockRestore();
  });

  it('reports an existing cross-process runtime lock as the only retryable engine error', async () => {
    const journalDir = path.join(dataDir, 'journal');
    await mkdir(journalDir, { recursive: true });
    await writeFile(path.join(journalDir, '.synthesis.lock'), '{"pid":123}');
    await expect(engine.synthesize('task-tts-4', payload)).rejects.toMatchObject({
      statusCode: 503,
      retryable: true,
    });
    expect(runtime.ensureReady).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects an unknown voice preset and out-of-range VoxCPM2 flow steps before runtime startup', async () => {
    await expect(engine.synthesize('task-tts-5', { ...payload, voiceProfileId: 'not-a-video-ware-preset' }))
      .rejects.toThrow('voice preset does not exist');
    await expect(engine.synthesize('task-tts-6', {
      ...payload,
      generationParameters: { steps: 40 },
    })).rejects.toThrow('between 2 and 32');
    expect(runtime.ensureReady).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('uses a typed permanent error for malformed Task IDs', async () => {
    await expect(engine.synthesize('../unsafe', payload)).rejects.toBeInstanceOf(LocalTtsEngineError);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});