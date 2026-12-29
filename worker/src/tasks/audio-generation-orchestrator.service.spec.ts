import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { MediaType, StorageBackendType, UploadStatus } from '@project/shared';
import { AudioGenerationOrchestratorService } from './audio-generation-orchestrator.service';
import { PocketBaseService } from '../shared/services/pocketbase.service';
import { StorageService } from '../shared/services/storage.service';
import { LocalTtsEngineService } from '../local-tts/local-tts.engine';
import { LocalTtsEngineError } from '../local-tts/local-tts.errors';
import { ConfigService } from '@nestjs/config';

describe('AudioGenerationOrchestratorService', () => {
  const uploadMutator = {
    getFirstByFilter: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  };
  const taskMutator = {
    ensureFullIngestTask: vi.fn(),
  };
  const mediaMutator = {
    getById: vi.fn(),
  };
  const pocketbase = {
    uploadMutator,
    taskMutator,
    mediaMutator,
    getClient: () => ({
      filter: (source: string, _bindings: Record<string, unknown>) => source,
    }),
  };
  const storage = {
    upload: vi.fn(),
    resolveFilePath: vi.fn(),
    cleanup: vi.fn(),
  };
  const localEngine = { synthesize: vi.fn() };
  const config = {
    get: vi.fn((key: string, fallback?: unknown) =>
      key === 'storage.type' ? StorageBackendType.LOCAL : fallback
    ),
  };

  let service: AudioGenerationOrchestratorService;
  let referenceDir: string;

  const payload = {
    text: 'Текст для локальной озвучки.',
    voiceProfileId: 'clear-narrator',
    seed: 42,
    generationParameters: { steps: 10, cfg: 2, temperature: 1 },
  };

  const synthesis = {
    audio: Buffer.from('wav-fixture'),
    audioSha256: 'A'.repeat(64),
    taskId: 'task-tts-1',
    voiceProfileId: 'clear-narrator',
    durationSeconds: 2.5,
    sampleRateHz: 48_000,
    channels: 1,
    bitDepth: 16,
    elapsedSeconds: 4.5,
    rtf: 1.8,
    adapter: 'llama.cpp',
    adapterVersion: 'v1.2.0',
    model: 'VoxCPM2',
    modelRevision: 'model-revision',
    runtime: 'llama-server',
    runtimeRevision: '7b923e60af99239b876f33c192b736623ab573cf',
    backend: 'Vulkan',
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    referenceDir = await mkdtemp(path.join(os.tmpdir(), 'video-ware-tts-reference-'));
    mediaMutator.getById.mockResolvedValue(null);
    storage.resolveFilePath.mockResolvedValue(path.join(referenceDir, 'speaker-reference.mp3'));
    storage.cleanup.mockResolvedValue(undefined);
    uploadMutator.getFirstByFilter.mockResolvedValue(null);
    taskMutator.ensureFullIngestTask.mockResolvedValue({
      task: { id: 'full-ingest-1' },
      created: true,
    });
    uploadMutator.create.mockResolvedValue({
      id: 'upload-1',
      name: 'narration-task-tts-1.wav',
      size: 0,
      status: UploadStatus.QUEUED,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    });
    uploadMutator.update.mockImplementation(async (id: string, changes: Record<string, unknown>) => ({
      id,
      name: changes.name,
      size: changes.size,
      status: changes.status,
      externalPath: changes.externalPath,
      bytesUploaded: changes.bytesUploaded,
    }));
    storage.upload.mockResolvedValue(undefined);
    localEngine.synthesize.mockImplementation(async (
      _taskId: string,
      _payload: unknown,
      referenceProvider?: () => Promise<{
        mediaId: string;
        sha256: string;
      }>
    ) => {
      const reference = referenceProvider
        ? await referenceProvider()
        : undefined;
      return {
        ...synthesis,
        ...(reference
          ? {
              referenceMediaId: reference.mediaId,
              referenceSha256: reference.sha256,
            }
          : {}),
      };
    });
    service = new AudioGenerationOrchestratorService(
      pocketbase as unknown as PocketBaseService,
      storage as unknown as StorageService,
      localEngine as unknown as LocalTtsEngineService,
      config as unknown as ConfigService
    );
  });

  afterEach(async () => {
    await rm(referenceDir, { recursive: true, force: true });
  });

  it('stores the local engine WAV as one ordinary Upload with a deterministic path', async () => {
    const result = await service.generate('task-tts-1', 'workspace-1', 'user-1', payload);
    expect(localEngine.synthesize).toHaveBeenCalledWith('task-tts-1', payload);
    expect(uploadMutator.create).toHaveBeenCalledWith(expect.objectContaining({
      name: 'narration-task-tts-1.wav',
      size: 0,
      status: UploadStatus.QUEUED,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    }));
    expect(uploadMutator.getFirstByFilter).toHaveBeenCalledWith(
      'WorkspaceRef = {:workspaceId} && UserRef = {:userId} && name = {:fileName}'
    );
    expect(storage.upload).toHaveBeenCalledWith('uploads/workspace-1/upload-1/original.wav', synthesis.audio);
    expect(uploadMutator.update).toHaveBeenCalledWith('upload-1', expect.objectContaining({
      name: 'narration-task-tts-1.wav',
      size: synthesis.audio.length,
      status: UploadStatus.UPLOADED,
      storageBackend: StorageBackendType.LOCAL,
      externalPath: 'uploads/workspace-1/upload-1/original.wav',
      bytesUploaded: synthesis.audio.length,
    }));
    expect(taskMutator.ensureFullIngestTask).toHaveBeenCalledWith(
      'workspace-1', 'user-1', 'upload-1'
    );
    expect(result).toEqual(expect.objectContaining({
      fullIngestTaskId: 'full-ingest-1',
      fullIngestTaskCreated: true,
      uploadId: 'upload-1',
      audioSha256: synthesis.audioSha256,
      durationSeconds: synthesis.durationSeconds,
      voiceProfileId: synthesis.voiceProfileId,
      modelRevision: synthesis.modelRevision,
      runtimeRevision: synthesis.runtimeRevision,
    }));
    expect(result).not.toHaveProperty('referenceSha256');
  });

  it('reuses the existing Upload and stable Task ID after a worker retry', async () => {
    uploadMutator.getFirstByFilter.mockResolvedValue({
      id: 'upload-1',
      name: 'narration-task-tts-1.wav',
      size: synthesis.audio.length,
      status: UploadStatus.UPLOADED,
      externalPath: 'uploads/workspace-1/upload-1/original.wav',
      bytesUploaded: synthesis.audio.length,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    });
    await service.generate('task-tts-1', 'workspace-1', 'user-1', payload);
    expect(uploadMutator.create).not.toHaveBeenCalled();
    expect(taskMutator.ensureFullIngestTask).toHaveBeenCalledWith(
      'workspace-1', 'user-1', 'upload-1'
    );
    expect(localEngine.synthesize).toHaveBeenCalledWith('task-tts-1', payload);
    expect(storage.upload).toHaveBeenCalledWith('uploads/workspace-1/upload-1/original.wav', synthesis.audio);
  });

  it('loads a workspace-owned WAV/MP3/FLAC Media reference and passes its hash to VoxCPM2', async () => {
    const referenceBytes = Buffer.from([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0]);
    const referencePath = path.join(referenceDir, 'speaker-reference.flac');
    await writeFile(referencePath, referenceBytes);
    const referenceUpload = {
      id: 'upload-reference-1',
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-2',
      status: UploadStatus.READY,
      size: referenceBytes.length,
      bytesUploaded: referenceBytes.length,
      storageBackend: StorageBackendType.LOCAL,
      externalPath: 'uploads/workspace-1/upload-reference-1/original.flac',
    };
    mediaMutator.getById.mockResolvedValue({
      id: 'media-reference-1',
      WorkspaceRef: 'workspace-1',
      mediaType: MediaType.AUDIO,
      duration: 8,
      expand: { UploadRef: referenceUpload },
    });
    storage.resolveFilePath.mockResolvedValue(referencePath);
    localEngine.synthesize.mockImplementation(async (_taskId, _payload, reference) => ({
      ...synthesis,
      referenceMediaId: reference.mediaId,
      referenceSha256: reference.sha256,
    }));

    const result = await service.generate(
      'task-tts-1',
      'workspace-1',
      'user-1',
      { ...payload, referenceMediaId: 'media-reference-1' }
    );

    const expectedSha = createHash('sha256')
      .update(referenceBytes)
      .digest('hex')
      .toUpperCase();
    expect(mediaMutator.getById).toHaveBeenCalledWith('media-reference-1', ['UploadRef']);
    expect(storage.resolveFilePath).toHaveBeenCalledWith({
      storagePath: referenceUpload.externalPath,
      storageBackend: StorageBackendType.LOCAL,
      recordId: expect.stringMatching(/^local-tts-reference-[0-9a-f-]{36}$/),
    });
    expect(storage.resolveFilePath.mock.calls[0][0].recordId).not.toBe(
      referenceUpload.id
    );
    expect(localEngine.synthesize).toHaveBeenCalledWith(
      'task-tts-1',
      { ...payload, referenceMediaId: 'media-reference-1' },
      expect.any(Function)
    );
    expect(storage.cleanup).toHaveBeenCalledWith(referencePath);
    expect(result).toMatchObject({
      referenceMediaId: 'media-reference-1',
      referenceSha256: expectedSha,
    });
  });

  it('rejects a speaker reference from another workspace and marks the narration Upload failed', async () => {
    mediaMutator.getById.mockResolvedValue({
      id: 'media-reference-1',
      WorkspaceRef: 'workspace-other',
      mediaType: MediaType.AUDIO,
      duration: 8,
      expand: {
        UploadRef: {
          id: 'upload-reference-1',
          WorkspaceRef: 'workspace-other',
          status: UploadStatus.READY,
          externalPath: 'uploads/workspace-other/upload-reference-1/original.mp3',
        },
      },
    });

    await expect(service.generate(
      'task-tts-1',
      'workspace-1',
      'user-1',
      { ...payload, referenceMediaId: 'media-reference-1' }
    )).rejects.toThrow('same workspace');

    expect(uploadMutator.create).toHaveBeenCalledTimes(1);
    expect(localEngine.synthesize).toHaveBeenCalledWith(
      'task-tts-1',
      { ...payload, referenceMediaId: 'media-reference-1' },
      expect.any(Function)
    );
    expect(uploadMutator.update).toHaveBeenCalledWith(
      'upload-1',
      expect.objectContaining({ status: UploadStatus.FAILED })
    );
  });

  it('rejects Windows path separators and nested paths in speaker reference storage keys', async () => {
    const maliciousPaths = [
      'uploads/workspace-1/upload-reference-1/..\\..\\workspace-other\\upload\\original.mp3',
      'uploads/workspace-1/upload-reference-1/nested/original.mp3',
    ];
    for (const externalPath of maliciousPaths) {
      mediaMutator.getById.mockResolvedValue({
        id: 'media-reference-1',
        WorkspaceRef: 'workspace-1',
        mediaType: MediaType.AUDIO,
        duration: 8,
        expand: {
          UploadRef: {
            id: 'upload-reference-1',
            WorkspaceRef: 'workspace-1',
            status: UploadStatus.READY,
            size: 8,
            bytesUploaded: 8,
            storageBackend: StorageBackendType.LOCAL,
            externalPath,
          },
        },
      });

      await expect(service.generate(
        'task-tts-1',
        'workspace-1',
        'user-1',
        { ...payload, referenceMediaId: 'media-reference-1' }
      )).rejects.toThrow('Upload path does not match');

      expect(storage.resolveFilePath).not.toHaveBeenCalled();
      expect(localEngine.synthesize).toHaveBeenCalledWith(
        'task-tts-1',
        { ...payload, referenceMediaId: 'media-reference-1' },
        expect.any(Function)
      );
      expect(uploadMutator.update).toHaveBeenCalledWith(
        'upload-1',
        expect.objectContaining({ status: UploadStatus.FAILED })
      );
      vi.clearAllMocks();
      storage.resolveFilePath.mockResolvedValue(path.join(referenceDir, 'speaker-reference.mp3'));
      storage.cleanup.mockResolvedValue(undefined);
    }
  });

  it('rejects speaker reference bytes that do not match the finalized Upload size', async () => {
    const referenceBytes = Buffer.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0]);
    const referencePath = path.join(referenceDir, 'speaker-reference.mp3');
    await writeFile(referencePath, referenceBytes);
    mediaMutator.getById.mockResolvedValue({
      id: 'media-reference-1',
      WorkspaceRef: 'workspace-1',
      mediaType: MediaType.AUDIO,
      duration: 8,
      expand: {
        UploadRef: {
          id: 'upload-reference-1',
          WorkspaceRef: 'workspace-1',
          status: UploadStatus.READY,
          size: referenceBytes.length + 1,
          bytesUploaded: referenceBytes.length + 1,
          storageBackend: StorageBackendType.LOCAL,
          externalPath: 'uploads/workspace-1/upload-reference-1/original.mp3',
        },
      },
    });
    storage.resolveFilePath.mockResolvedValue(referencePath);

    await expect(service.generate(
      'task-tts-1',
      'workspace-1',
      'user-1',
      { ...payload, referenceMediaId: 'media-reference-1' }
    )).rejects.toThrow('do not match the finalized Upload size');
    expect(storage.resolveFilePath).toHaveBeenCalledTimes(1);
    expect(localEngine.synthesize).toHaveBeenCalledWith(
      'task-tts-1',
      { ...payload, referenceMediaId: 'media-reference-1' },
      expect.any(Function)
    );
    expect(uploadMutator.create).toHaveBeenCalledTimes(1);
    expect(uploadMutator.update).toHaveBeenCalledWith(
      'upload-1',
      expect.objectContaining({ status: UploadStatus.FAILED })
    );
  });

  it('rejects non-audio Media and speaker references longer than 30 seconds', async () => {
    mediaMutator.getById.mockResolvedValue({
      id: 'media-reference-1',
      WorkspaceRef: 'workspace-1',
      mediaType: MediaType.VIDEO,
      duration: 8,
      expand: {
        UploadRef: {
          id: 'upload-reference-1',
          WorkspaceRef: 'workspace-1',
          status: UploadStatus.READY,
          externalPath: 'uploads/workspace-1/upload-reference-1/original.mp3',
        },
      },
    });
    await expect(service.generate(
      'task-tts-1',
      'workspace-1',
      'user-1',
      { ...payload, referenceMediaId: 'media-reference-1' }
    )).rejects.toThrow('audio Media record');

    mediaMutator.getById.mockResolvedValue({
      id: 'media-reference-1',
      WorkspaceRef: 'workspace-1',
      mediaType: MediaType.AUDIO,
      duration: 31,
      expand: {
        UploadRef: {
          id: 'upload-reference-1',
          WorkspaceRef: 'workspace-1',
          status: UploadStatus.READY,
          externalPath: 'uploads/workspace-1/upload-reference-1/original.mp3',
        },
      },
    });
    await expect(service.generate(
      'task-tts-1',
      'workspace-1',
      'user-1',
      { ...payload, referenceMediaId: 'media-reference-1' }
    )).rejects.toThrow('no longer than 30 seconds');
    expect(localEngine.synthesize).toHaveBeenCalledTimes(2);
    expect(uploadMutator.update).toHaveBeenCalledWith(
      'upload-1',
      expect.objectContaining({ status: UploadStatus.FAILED })
    );
  });

  it('refuses to write into an Upload path that does not match the deterministic key', async () => {
    uploadMutator.getFirstByFilter.mockResolvedValue({
      id: 'upload-1',
      name: 'narration-task-tts-1.wav',
      size: 0,
      status: UploadStatus.QUEUED,
      externalPath: 'uploads/other-workspace/other-upload/original.wav',
      bytesUploaded: 0,
    });
    await expect(service.generate('task-tts-1', 'workspace-1', 'user-1', payload))
      .rejects.toThrow('Upload storage path does not match its deterministic task path');
    expect(localEngine.synthesize).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('preserves a queued Upload when the synthesis outcome is unknown', async () => {
    localEngine.synthesize.mockRejectedValue(new LocalTtsEngineError(
      'The previous synthesis outcome is unknown. Automatic regeneration is blocked.',
      undefined,
      false,
      undefined,
      true
    ));
    await expect(service.generate('task-tts-1', 'workspace-1', 'user-1', payload))
      .rejects.toMatchObject({ outcomeUnknown: true, retryable: false });
    expect(storage.upload).not.toHaveBeenCalled();
    expect(uploadMutator.update).not.toHaveBeenCalled();
  });

  it('does not downgrade a PROCESSING narration Upload after a permanent synthesis error', async () => {
    uploadMutator.getFirstByFilter.mockResolvedValue({
      id: 'upload-1',
      name: 'narration-task-tts-1.wav',
      size: 0,
      status: UploadStatus.PROCESSING,
      externalPath: 'uploads/workspace-1/upload-1/original.wav',
      bytesUploaded: 0,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    });
    localEngine.synthesize.mockRejectedValue(
      new LocalTtsEngineError('The TTS request was rejected permanently.', 400, false)
    );

    await expect(
      service.generate('task-tts-1', 'workspace-1', 'user-1', payload)
    ).rejects.toThrow('rejected permanently');

    expect(uploadMutator.update).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('keeps the queued Upload when the runtime lock explicitly reports busy', async () => {
    localEngine.synthesize.mockRejectedValue(new LocalTtsEngineError('runtime busy', 503, true));
    await expect(service.generate('task-tts-1', 'workspace-1', 'user-1', payload))
      .rejects.toMatchObject({ statusCode: 503, retryable: true });
    expect(uploadMutator.update).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('preserves READY status when replaying a successfully ingested narration task', async () => {
    uploadMutator.getFirstByFilter.mockResolvedValue({
      id: 'upload-1',
      name: 'narration-task-tts-1.wav',
      size: synthesis.audio.length,
      status: UploadStatus.READY,
      externalPath: 'uploads/workspace-1/upload-1/original.wav',
      bytesUploaded: synthesis.audio.length,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    });
    await service.generate('task-tts-1', 'workspace-1', 'user-1', payload);
    expect(localEngine.synthesize).toHaveBeenCalledWith('task-tts-1', payload);
    expect(storage.upload).toHaveBeenCalledWith('uploads/workspace-1/upload-1/original.wav', synthesis.audio);
    expect(uploadMutator.update).toHaveBeenCalledWith('upload-1', expect.objectContaining({ status: UploadStatus.READY }));
  });

  it('does not downgrade an already-uploaded record when the local journal conflicts', async () => {
    uploadMutator.getFirstByFilter.mockResolvedValue({
      id: 'upload-1',
      name: 'narration-task-tts-1.wav',
      size: synthesis.audio.length,
      status: UploadStatus.UPLOADED,
      externalPath: 'uploads/workspace-1/upload-1/original.wav',
      bytesUploaded: synthesis.audio.length,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    });
    localEngine.synthesize.mockRejectedValue(new LocalTtsEngineError('journal conflict'));
    await expect(service.generate('task-tts-1', 'workspace-1', 'user-1', payload))
      .rejects.toThrow('journal conflict');
    expect(uploadMutator.update).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });
});