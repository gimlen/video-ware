import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LOCAL_TTS_VOICE_PRESETS, findLocalTtsVoicePreset, type GenerateSpeechPayload } from '@project/shared';
import { createHash, randomUUID } from 'node:crypto';
import { open, mkdir, readFile, rename, unlink, type FileHandle } from 'node:fs/promises';
import * as path from 'node:path';
import { LocalTtsEngineError } from './local-tts.errors';
import { LocalTtsRuntimeService } from './local-tts.runtime';

interface WavMetadata {
  durationSeconds: number;
  sampleRateHz: number;
  channels: number;
  bitDepth: number;
}

interface JournalRecord {
  version: 1;
  taskId: string;
  fingerprint: string;
  state: 'running' | 'unknown' | 'failed' | 'completed';
  createdAt: string;
  updatedAt: string;
  engineCommit: string;
  modelRevision: string;
  referenceMediaId?: string;
  referenceSha256?: string;
  backend?: string;
  error?: string;
  audioSha256?: string;
  metadata?: WavMetadata & { elapsedSeconds: number; rtf: number };
}

export interface LocalTtsSpeakerReference {
  mediaId: string;
  fileName: string;
  mimeType: 'audio/wav' | 'audio/mpeg' | 'audio/flac';
  audio: Buffer;
  sha256: string;
  durationSeconds: number;
}

export interface LocalTtsSynthesisResult {
  audio: Buffer;
  audioSha256: string;
  taskId: string;
  voiceProfileId: string;
  referenceMediaId?: string;
  referenceSha256?: string;
  durationSeconds: number;
  sampleRateHz: number;
  channels: number;
  bitDepth: number;
  elapsedSeconds: number;
  rtf: number;
  adapter: string;
  adapterVersion: string;
  model: string;
  modelRevision: string;
  runtime: string;
  runtimeRevision: string;
  backend: string;
}

@Injectable()
export class LocalTtsEngineService {
  private readonly engineCommit = '7b923e60af99239b876f33c192b736623ab573cf';

  constructor(
    private readonly runtime: LocalTtsRuntimeService,
    private readonly configService: ConfigService
  ) {}

  listProfiles() {
    return LOCAL_TTS_VOICE_PRESETS.map(({ id, name, language }) => ({ id, name, language }));
  }

  async synthesize(
    taskId: string,
    payload: GenerateSpeechPayload,
    reference?: LocalTtsSpeakerReference | (() => Promise<LocalTtsSpeakerReference>)
  ): Promise<LocalTtsSynthesisResult> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) {
      throw new LocalTtsEngineError('Speech task ID is invalid.');
    }
    const preset = findLocalTtsVoicePreset(payload.voiceProfileId);
    if (!preset) {
      throw new LocalTtsEngineError('The selected Video Ware voice preset does not exist.');
    }

    const referenceProvider =
      typeof reference === 'function' ? reference : undefined;
    let resolvedReference =
      typeof reference === 'function' ? undefined : reference;

    if ((referenceProvider || resolvedReference) && !payload.referenceMediaId) {
      throw new LocalTtsEngineError(
        'A speaker reference was supplied without a referenceMediaId in the Task payload.'
      );
    }

    const validateSpeakerReference = (
      candidate?: LocalTtsSpeakerReference
    ): void => {
      if (payload.referenceMediaId && !candidate) {
        throw new LocalTtsEngineError(
          'The selected speaker reference could not be loaded from this workspace.'
        );
      }
      if (!candidate) return;
      if (
        candidate.mediaId !== payload.referenceMediaId ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(candidate.mediaId)
      ) {
        throw new LocalTtsEngineError(
          'The loaded speaker reference does not match the narration Task payload.'
        );
      }
      if (
        !Buffer.isBuffer(candidate.audio) ||
        candidate.audio.length === 0 ||
        candidate.audio.length > 32 * 1024 * 1024 ||
        !(candidate.durationSeconds > 0 && candidate.durationSeconds <= 30) ||
        !['audio/wav', 'audio/mpeg', 'audio/flac'].includes(candidate.mimeType) ||
        !/^[A-Fa-f0-9]{64}$/.test(candidate.sha256)
      ) {
        throw new LocalTtsEngineError(
          'The speaker reference must be a WAV, MP3 or FLAC audio clip no longer than 30 seconds and 32 MiB with a valid SHA-256.'
        );
      }
      const actualReferenceSha256 = createHash('sha256')
        .update(candidate.audio)
        .digest('hex')
        .toUpperCase();
      if (actualReferenceSha256 !== candidate.sha256.toUpperCase()) {
        throw new LocalTtsEngineError(
          'The speaker reference SHA-256 does not match the validated audio bytes.'
        );
      }
    };

    if (resolvedReference) validateSpeakerReference(resolvedReference);

    const flowSteps =
      payload.generationParameters?.steps ??
      payload.generationParameters?.timesteps;
    if (flowSteps !== undefined && (flowSteps < 2 || flowSteps > 32)) {
      throw new LocalTtsEngineError(
        'VoxCPM2 flow_steps must be between 2 and 32.'
      );
    }

    const dataDir = path.resolve(
      this.configService.get<string>('localTts.dataDir', './data/local-tts')
    );
    const journalDir = path.join(dataDir, 'journal');
    const artifactsDir = path.join(dataDir, 'artifacts');
    await mkdir(journalDir, { recursive: true });
    await mkdir(artifactsDir, { recursive: true });
    const releaseLock = await this.acquireRuntimeLock(
      path.join(journalDir, '.synthesis.lock')
    );
    try {
      const journalPath = path.join(journalDir, taskId + '.json');
      const artifactPath = path.join(artifactsDir, taskId + '.wav');
      const modelRevision = this.configService.get<string>(
        'localTts.modelRevision',
        'unverified-local-model'
      );
      const existing = await this.readJournal(journalPath);

      if (!existing) {
        // A WAV without its journal cannot prove which request produced it.
        // Never overwrite or silently reuse such an orphaned artifact.
        try {
          await readFile(artifactPath);
          throw new LocalTtsEngineError(
            'An orphaned local TTS artifact exists without a journal entry. Reconcile it before creating another synthesis.'
          );
        } catch (error) {
          if (error instanceof LocalTtsEngineError) throw error;
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new LocalTtsEngineError(
              'Could not inspect the existing local TTS artifact.',
              undefined,
              false,
              { cause: error }
            );
          }
        }
      }

      if (existing) {
        if (
          existing.engineCommit !== this.engineCommit ||
          existing.modelRevision !== modelRevision
        ) {
          throw new LocalTtsEngineError(
            'The completed Task journal belongs to a different engine/model revision. Reconcile or migrate it before replay.'
          );
        }

        // A Task whose synthesis has already completed must replay the exact
        // persisted WAV even if its source Media was later deleted or moved.
        // The journal's reference identity/hash are authoritative for replay.
        // A caller that already has the reference bytes may still provide them;
        // in that case changed bytes deliberately conflict with the Task ID.
        let fingerprintReferenceMediaId = resolvedReference?.mediaId;
        let fingerprintReferenceSha256 = resolvedReference?.sha256.toUpperCase();
        if (payload.referenceMediaId && !resolvedReference) {
          if (
            existing.referenceMediaId !== payload.referenceMediaId ||
            !existing.referenceSha256 ||
            !/^[A-Fa-f0-9]{64}$/.test(existing.referenceSha256)
          ) {
            throw new LocalTtsEngineError(
              'This speech Task ID is already bound to different synthesis inputs. Create a new Task to change the request.'
            );
          }
          fingerprintReferenceMediaId = existing.referenceMediaId;
          fingerprintReferenceSha256 = existing.referenceSha256.toUpperCase();
        }

        const fingerprint = this.fingerprint(
          payload,
          preset.description,
          modelRevision,
          fingerprintReferenceMediaId,
          fingerprintReferenceSha256
        );
        if (existing.fingerprint !== fingerprint) {
          throw new LocalTtsEngineError(
            'This speech Task ID is already bound to different synthesis inputs. Create a new Task to change the request.'
          );
        }
        if (existing.state !== 'completed') {
          throw new LocalTtsEngineError(
            'The previous synthesis outcome is ' +
              existing.state +
              '. Automatic regeneration is blocked; reconcile the local TTS journal before retrying.',
            undefined,
            false,
            undefined,
            true
          );
        }
        return await this.replayCompleted(
          existing,
          artifactPath,
          payload.voiceProfileId,
          modelRevision
        );
      }

      // Resolve the workspace Media lazily, after journal lookup. A completed
      // Task never needs to reopen its original reference; a new Task must.
      if (referenceProvider) {
        resolvedReference = await referenceProvider();
      }
      validateSpeakerReference(resolvedReference);
      const referenceSha256 = resolvedReference?.sha256.toUpperCase();
      const fingerprint = this.fingerprint(
        payload,
        preset.description,
        modelRevision,
        resolvedReference?.mediaId,
        referenceSha256
      );

      const baseUrl = await this.runtime.ensureReady();
      const backend = this.runtime.backend;
      if (!backend || backend === 'unknown') {
        throw new LocalTtsEngineError(
          'The local TTS runtime did not report its verified inference backend.'
        );
      }
      const startedAt = Date.now();
      const record: JournalRecord = {
        version: 1,
        taskId,
        fingerprint,
        state: 'running',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        engineCommit: this.engineCommit,
        modelRevision,
        ...(resolvedReference
          ? {
              referenceMediaId: resolvedReference.mediaId,
              referenceSha256,
            }
          : {}),
        backend,
      };
      await this.writeJournal(journalPath, record);

      try {
        const audio = await this.requestSpeech(
          baseUrl,
          payload,
          preset.description,
          resolvedReference
        );
        const metadata = inspectLocalTtsWav(audio);
        const audioSha256 = createHash('sha256')
          .update(audio)
          .digest('hex')
          .toUpperCase();
        const elapsedSeconds = Math.max(
          0.001,
          (Date.now() - startedAt) / 1000
        );
        const resultMetadata = {
          ...metadata,
          elapsedSeconds,
          rtf: metadata.durationSeconds / elapsedSeconds,
        };
        await this.writeBinaryAtomic(artifactPath, audio);
        record.state = 'completed';
        record.audioSha256 = audioSha256;
        record.metadata = resultMetadata;
        record.updatedAt = new Date().toISOString();
        await this.writeJournal(journalPath, record);
        return this.toResult(
          audio,
          audioSha256,
          taskId,
          payload.voiceProfileId,
          resultMetadata,
          modelRevision,
          backend,
          resolvedReference?.mediaId,
          referenceSha256
        );
      } catch (error) {
        record.state =
          error instanceof LocalTtsEngineError &&
          error.statusCode !== undefined &&
          error.statusCode >= 400 &&
          error.statusCode < 500
            ? 'failed'
            : 'unknown';
        record.error = (
          error instanceof Error ? error.message : String(error)
        ).slice(0, 2000);
        record.updatedAt = new Date().toISOString();
        try {
          await this.writeJournal(journalPath, record);
        } catch (journalError) {
          // The request may already have reached the model process. If the
          // fail-closed journal update cannot be persisted, BullMQ must still
          // not retry synthesis automatically.
          throw new LocalTtsEngineError(
            'The synthesis outcome is unknown and its journal update failed. Automatic regeneration is blocked; inspect the local runtime and artifact directories before resuming the Task.',
            undefined,
            false,
            { cause: journalError },
            true
          );
        }
        if (error instanceof LocalTtsEngineError) {
          if (record.state === 'unknown' && !error.outcomeUnknown) {
            throw new LocalTtsEngineError(
              error.message,
              error.statusCode,
              error.retryable,
              { cause: error },
              true
            );
          }
          throw error;
        }
        throw new LocalTtsEngineError(
          'The local synthesis outcome is unknown. The Task journal was preserved and automatic regeneration is blocked.',
          undefined,
          false,
          { cause: error },
          record.state === 'unknown'
        );
      }
    } finally {
      await releaseLock();
    }
  }

  private fingerprint(
    payload: GenerateSpeechPayload,
    voiceDescription: string,
    modelRevision: string,
    referenceMediaId?: string,
    referenceSha256?: string
  ): string {
    const normalized: Record<string, unknown> = {
      text: payload.text.trim(),
      voiceProfileId: payload.voiceProfileId,
      voiceDescription,
      seed: payload.seed,
      instruction: payload.instruction?.trim() || '',
      generationParameters: payload.generationParameters || {},
      engineCommit: this.engineCommit,
      modelRevision,
    };
    // Omit these keys for requests without a reference so existing v1
    // completed journals retain their original fingerprint and remain replayable.
    if (referenceMediaId && referenceSha256) {
      normalized.referenceMediaId = referenceMediaId;
      normalized.referenceSha256 = referenceSha256;
    }
    return createHash('sha256')
      .update(JSON.stringify(normalized))
      .digest('hex')
      .toUpperCase();
  }

  private async requestSpeech(
    baseUrl: URL,
    payload: GenerateSpeechPayload,
    presetDescription: string,
    reference?: LocalTtsSpeakerReference
  ): Promise<Buffer> {
    // A reference recording supplies speaker identity. Do not also prepend
    // a voice-design preset that could contradict the person in the reference;
    // an explicit delivery instruction remains active in either mode.
    const directions = [
      ...(reference ? [] : [presetDescription]),
      payload.instruction?.trim(),
    ]
      .filter(Boolean)
      .join(' ');
    const body: Record<string, unknown> = {
      input: (directions ? '(' + directions + ')' : '') + payload.text.trim(),
      seed: payload.seed,
      response_format: 'wav',
      stream: false,
    };
    const params = payload.generationParameters;
    const flowSteps = params?.steps ?? params?.timesteps;
    if (flowSteps !== undefined) body.flow_steps = flowSteps;
    if (params?.cfg !== undefined) body.cfg_scale = params.cfg;
    if (params?.temperature !== undefined) body.temperature = params.temperature;

    let requestBody: BodyInit;
    const headers: Record<string, string> = { Accept: 'audio/wav' };
    if (reference) {
      const form = new FormData();
      for (const [key, value] of Object.entries(body)) {
        form.set(key, String(value));
      }
      form.set(
        'speaker_ref',
        new Blob([new Uint8Array(reference.audio)], { type: reference.mimeType }),
        reference.fileName
      );
      requestBody = form;
    } else {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await fetch(new URL('/tts', baseUrl), {
        method: 'POST',
        headers,
        body: requestBody,
        signal: AbortSignal.timeout(this.configService.get<number>('localTts.requestTimeoutMs', 900000)),
      });
    } catch (error) {
      throw new LocalTtsEngineError('The local synthesis outcome is unknown because the worker lost contact with the managed TTS process after submitting the request.', undefined, false, { cause: error });
    }
    if (!response.ok) {
      const details = (await response.text()).slice(0, 2000);
      throw new LocalTtsEngineError('llama-server returned HTTP ' + response.status + ': ' + details, response.status);
    }
    const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (contentType !== 'audio/wav') throw new LocalTtsEngineError('llama-server returned an unexpected content type: ' + (contentType || 'missing') + '.');
    return await this.readBoundedBody(response);
  }

  private async readBoundedBody(response: Response): Promise<Buffer> {
    const maxBytes = this.configService.get<number>('localTts.maxAudioBytes', 536870912);
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) throw new LocalTtsEngineError('Generated WAV exceeds the configured size limit.');
    if (!response.body) throw new LocalTtsEngineError('llama-server returned an empty response body.');
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maxBytes) {
          await reader.cancel();
          throw new LocalTtsEngineError('Generated WAV exceeds the configured size limit.');
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock();
    }
    if (total === 0) throw new LocalTtsEngineError('llama-server returned an empty WAV.');
    return Buffer.concat(chunks, total);
  }

  private async acquireRuntimeLock(lockPath: string): Promise<() => Promise<void>> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(lockPath, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      await handle.sync();
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => undefined);
        await unlink(lockPath).catch(() => undefined);
      }
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new LocalTtsEngineError('The local TTS runtime is busy or a previous worker left a lock that requires manual inspection.', 503, true);
      }
      throw new LocalTtsEngineError('Could not acquire the local TTS runtime lock: ' + (error instanceof Error ? error.message : String(error)));
    }
    return async () => {
      await handle?.close().catch(() => undefined);
      await unlink(lockPath).catch(() => undefined);
    };
  }

  private async readJournal(filePath: string): Promise<JournalRecord | undefined> {
    try {
      const value = JSON.parse(await readFile(filePath, 'utf8')) as JournalRecord;
      const expectedTaskId = path.basename(filePath, '.json');
      if (
        value.version !== 1 ||
        value.taskId !== expectedTaskId ||
        typeof value.fingerprint !== 'string' ||
        !['running', 'unknown', 'failed', 'completed'].includes(value.state)
      ) {
        throw new Error('unsupported or mismatched journal identity');
      }
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new LocalTtsEngineError('The local TTS journal is unreadable or corrupt; automatic synthesis is blocked.', undefined, false, { cause: error }, true);
    }
  }

  private async writeJournal(filePath: string, record: JournalRecord): Promise<void> {
    await this.writeAtomic(filePath, Buffer.from(JSON.stringify(record, null, 2), 'utf8'));
  }

  private async writeBinaryAtomic(filePath: string, data: Buffer): Promise<void> {
    await this.writeAtomic(filePath, data);
  }

  private async writeAtomic(filePath: string, data: Buffer): Promise<void> {
    const tempPath = filePath + '.' + process.pid + '.' + randomUUID() + '.tmp';
    const handle = await open(tempPath, 'wx', 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tempPath, filePath);
  }

  private async replayCompleted(record: JournalRecord, artifactPath: string, voiceProfileId: string, modelRevision: string): Promise<LocalTtsSynthesisResult> {
    if (!record.audioSha256 || !record.metadata) {
      throw new LocalTtsEngineError(
        'The completed TTS journal has no verified artifact metadata. Automatic regeneration is blocked.',
        undefined,
        false,
        undefined,
        true
      );
    }
    let audio: Buffer;
    try {
      audio = await readFile(artifactPath);
    } catch (error) {
      throw new LocalTtsEngineError(
        'The completed TTS artifact is missing; automatic regeneration is blocked.',
        undefined,
        false,
        { cause: error },
        true
      );
    }
    const actualSha = createHash('sha256').update(audio).digest('hex').toUpperCase();
    let wav: WavMetadata;
    try {
      wav = inspectLocalTtsWav(audio);
    } catch (error) {
      throw new LocalTtsEngineError(
        'The completed TTS artifact is not a valid WAV; automatic regeneration is blocked.',
        undefined,
        false,
        { cause: error },
        true
      );
    }
    if (actualSha !== record.audioSha256 || !sameWavMetadata(wav, record.metadata)) {
      throw new LocalTtsEngineError('The completed TTS artifact no longer matches its journal. Automatic regeneration is blocked.', undefined, false, undefined, true);
    }
    return this.toResult(
      audio,
      actualSha,
      record.taskId,
      voiceProfileId,
      record.metadata,
      modelRevision,
      record.backend || this.configService.get<string>('localTts.requiredBackend', 'Vulkan'),
      record.referenceMediaId,
      record.referenceSha256
    );
  }

  private toResult(
    audio: Buffer,
    audioSha256: string,
    taskId: string,
    voiceProfileId: string,
    metadata: WavMetadata & { elapsedSeconds: number; rtf: number },
    modelRevision: string,
    backend: string,
    referenceMediaId?: string,
    referenceSha256?: string
  ): LocalTtsSynthesisResult {
    return {
      audio,
      audioSha256,
      taskId,
      voiceProfileId,
      ...(referenceMediaId ? { referenceMediaId } : {}),
      ...(referenceSha256 ? { referenceSha256 } : {}),
      durationSeconds: metadata.durationSeconds,
      sampleRateHz: metadata.sampleRateHz,
      channels: metadata.channels,
      bitDepth: metadata.bitDepth,
      elapsedSeconds: metadata.elapsedSeconds,
      rtf: metadata.rtf,
      adapter: 'llama.cpp',
      adapterVersion: 'v1.2.0',
      model: 'VoxCPM2',
      modelRevision,
      runtime: 'llama-server',
      runtimeRevision: this.engineCommit,
      backend,
    };
  }
}

function sameWavMetadata(a: WavMetadata, b: WavMetadata): boolean {
  return a.sampleRateHz === b.sampleRateHz && a.channels === b.channels && a.bitDepth === b.bitDepth && Math.abs(a.durationSeconds - b.durationSeconds) <= 0.02;
}

export function inspectLocalTtsWav(buffer: Buffer): WavMetadata {
  if (
    buffer.length < 44 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new LocalTtsEngineError('llama-server did not return a valid RIFF/WAVE file.');
  }

  const riffEnd = buffer.readUInt32LE(4) + 8;
  if (riffEnd !== buffer.length || riffEnd < 44) {
    throw new LocalTtsEngineError('llama-server returned a truncated or trailing-data RIFF/WAVE file.');
  }

  let offset = 12;
  let sampleRateHz: number | undefined;
  let channels: number | undefined;
  let bitDepth: number | undefined;
  let audioFormat: number | undefined;
  let byteRate: number | undefined;
  let blockAlign: number | undefined;
  let dataBytes: number | undefined;
  let sawFormat = false;
  let sawData = false;

  while (offset + 8 <= riffEnd) {
    const chunkName = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;
    if (chunkEnd > riffEnd) {
      throw new LocalTtsEngineError('llama-server returned a truncated WAV chunk.');
    }

    if (chunkName === 'fmt ') {
      if (sawFormat || chunkSize < 16) {
        throw new LocalTtsEngineError('llama-server returned an invalid WAV fmt chunk.');
      }
      sawFormat = true;
      audioFormat = buffer.readUInt16LE(chunkStart);
      channels = buffer.readUInt16LE(chunkStart + 2);
      sampleRateHz = buffer.readUInt32LE(chunkStart + 4);
      byteRate = buffer.readUInt32LE(chunkStart + 8);
      blockAlign = buffer.readUInt16LE(chunkStart + 12);
      bitDepth = buffer.readUInt16LE(chunkStart + 14);
    } else if (chunkName === 'data') {
      if (sawData) {
        throw new LocalTtsEngineError('llama-server returned multiple WAV data chunks.');
      }
      sawData = true;
      dataBytes = chunkSize;
    }

    offset = chunkEnd + (chunkSize % 2);
    if (offset > riffEnd) {
      throw new LocalTtsEngineError('llama-server returned a WAV chunk without its required padding byte.');
    }
  }

  if (offset !== riffEnd) {
    throw new LocalTtsEngineError('llama-server returned an incomplete WAV chunk header.');
  }

  const expectedBlockAlign =
    channels !== undefined && bitDepth !== undefined
      ? channels * (bitDepth / 8)
      : undefined;
  const expectedByteRate =
    expectedBlockAlign !== undefined && sampleRateHz !== undefined
      ? sampleRateHz * expectedBlockAlign
      : undefined;

  if (
    audioFormat !== 1 ||
    channels !== 1 ||
    sampleRateHz !== 48000 ||
    bitDepth !== 16 ||
    blockAlign !== expectedBlockAlign ||
    byteRate !== expectedByteRate ||
    dataBytes === undefined ||
    dataBytes <= 0 ||
    expectedBlockAlign === undefined ||
    dataBytes % expectedBlockAlign !== 0
  ) {
    throw new LocalTtsEngineError(
      'Generated WAV must be uncompressed PCM16 mono at 48000 Hz with consistent block alignment and byte rate.'
    );
  }

  return {
    durationSeconds: dataBytes / (sampleRateHz * channels * (bitDepth / 8)),
    sampleRateHz,
    channels,
    bitDepth,
  };
}
