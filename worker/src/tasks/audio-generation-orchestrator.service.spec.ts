import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageBackendType, UploadStatus } from '@project/shared';
import { AudioGenerationOrchestratorService } from './audio-generation-orchestrator.service';
import { PocketBaseService } from '../shared/services/pocketbase.service';
import { StorageService } from '../shared/services/storage.service';
import { AutoActorTtsClient, AutoActorTtsClientError } from '../local-tts/autoactor-tts.client';
import { ConfigService } from '@nestjs/config';

describe('AudioGenerationOrchestratorService', () => {
  const uploadMutator = {
    getFirstByFilter: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  };
  const pocketbase = {
    uploadMutator,
    getClient: () => ({
      filter: (source: string, _bindings: Record<string, unknown>) => source,
    }),
  };
  const storage = { upload: vi.fn() };
  const autoActor = { synthesize: vi.fn() };
  const config = {
    get: vi.fn((key: string, fallback?: unknown) =>
      key === 'storage.type' ? StorageBackendType.LOCAL : fallback
    ),
  };

  let service: AudioGenerationOrchestratorService;

  const payload = {
    text: 'Текст для локальной озвучки.',
    voiceProfileId: 'voice-main',
    seed: 42,
    generationParameters: { steps: 200, timesteps: 10, cfg: 2, temperature: 1 },
  };

  const synthesis = {
    audio: Buffer.from('wav-fixture'),
    audioSha256: 'A'.repeat(64),
    requestId: 'task-tts-1',
    voiceProfileId: 'voice-main',
    durationSeconds: 2.5,
    sampleRateHz: 48_000,
    channels: 1,
    bitDepth: 16,
    elapsedSeconds: 4.5,
    rtf: 1.8,
    adapter: 'voxcpm2-cli',
    adapterVersion: '1.0',
    model: 'VoxCPM2',
    modelRevision: 'model-revision',
    runtime: 'voxcpm2-cli',
    runtimeRevision: 'runtime-revision',
    backend: 'Vulkan',
    referenceSha256: 'B'.repeat(64),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    uploadMutator.getFirstByFilter.mockResolvedValue(null);
    uploadMutator.create.mockResolvedValue({
      id: 'upload-1',
      name: 'narration-task-tts-1.wav',
      size: 0,
      status: UploadStatus.QUEUED,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    });
    uploadMutator.update.mockImplementation(
      async (id: string, changes: Record<string, unknown>) => ({
        id,
        name: changes.name,
        size: changes.size,
        status: changes.status,
        externalPath: changes.externalPath,
        bytesUploaded: changes.bytesUploaded,
      })
    );
    storage.upload.mockResolvedValue(undefined);
    autoActor.synthesize.mockResolvedValue(synthesis);
    service = new AudioGenerationOrchestratorService(
      pocketbase as unknown as PocketBaseService,
      storage as unknown as StorageService,
      autoActor as unknown as AutoActorTtsClient,
      config as unknown as ConfigService
    );
  });

  it('stores the AutoActor WAV as one ordinary Upload with a deterministic path', async () => {
    const result = await service.generate(
      'task-tts-1',
      'workspace-1',
      'user-1',
      payload
    );

    expect(autoActor.synthesize).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'task-tts-1',
        text: payload.text,
        voiceProfileId: 'voice-main',
        seed: 42,
      })
    );
    expect(uploadMutator.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'narration-task-tts-1.wav',
        size: 0,
        status: UploadStatus.QUEUED,
        WorkspaceRef: 'workspace-1',
        UserRef: 'user-1',
      })
    );
    expect(uploadMutator.getFirstByFilter).toHaveBeenCalledWith(
      'WorkspaceRef = {:workspaceId} && UserRef = {:userId} && name = {:fileName}'
    );
    expect(storage.upload).toHaveBeenCalledWith(
      'uploads/workspace-1/upload-1/original.wav',
      synthesis.audio
    );
    expect(uploadMutator.update).toHaveBeenCalledWith(
      'upload-1',
      expect.objectContaining({
        name: 'narration-task-tts-1.wav',
        size: synthesis.audio.length,
        status: UploadStatus.UPLOADED,
        storageBackend: StorageBackendType.LOCAL,
        externalPath: 'uploads/workspace-1/upload-1/original.wav',
        bytesUploaded: synthesis.audio.length,
      })
    );
    expect(result).toEqual(
      expect.objectContaining({
        uploadId: 'upload-1',
        audioSha256: synthesis.audioSha256,
        durationSeconds: synthesis.durationSeconds,
        voiceProfileId: synthesis.voiceProfileId,
        modelRevision: synthesis.modelRevision,
        runtimeRevision: synthesis.runtimeRevision,
      })
    );
  });

  it('reuses the existing Upload and the same AutoActor request ID after a worker retry', async () => {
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
    expect(autoActor.synthesize).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'task-tts-1' })
    );
    expect(storage.upload).toHaveBeenCalledWith(
      'uploads/workspace-1/upload-1/original.wav',
      synthesis.audio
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

    await expect(
      service.generate('task-tts-1', 'workspace-1', 'user-1', payload)
    ).rejects.toThrow('Upload storage path does not match its deterministic task path');

    expect(autoActor.synthesize).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('does not convert an AutoActor timeout into a new request ID', async () => {
    autoActor.synthesize.mockRejectedValue(
      new Error('AutoActor request timed out; retry with the same task ID')
    );

    await expect(
      service.generate('task-tts-1', 'workspace-1', 'user-1', payload)
    ).rejects.toThrow('retry with the same task ID');

    expect(storage.upload).not.toHaveBeenCalled();
    expect(autoActor.synthesize.mock.calls[0][0].requestId).toBe('task-tts-1');
  });


  it('marks a queued Upload FAILED when AutoActor rejects a permanent request', async () => {
    autoActor.synthesize.mockRejectedValue(
      new AutoActorTtsClientError('voice profile is not approved', 409)
    );

    await expect(
      service.generate('task-tts-1', 'workspace-1', 'user-1', payload)
    ).rejects.toThrow('voice profile is not approved');

    expect(uploadMutator.update).toHaveBeenCalledWith(
      'upload-1',
      expect.objectContaining({
        status: UploadStatus.FAILED,
        errorMessage: 'voice profile is not approved',
      })
    );
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('leaves a queued Upload retryable after a transport failure with unknown outcome', async () => {
    autoActor.synthesize.mockRejectedValue(
      new AutoActorTtsClientError(
        'request outcome unknown',
        undefined,
        undefined,
        true
      )
    );

    await expect(
      service.generate('task-tts-1', 'workspace-1', 'user-1', payload)
    ).rejects.toThrow('request outcome unknown');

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

    expect(autoActor.synthesize).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'task-tts-1' })
    );
    expect(storage.upload).toHaveBeenCalledWith(
      'uploads/workspace-1/upload-1/original.wav',
      synthesis.audio
    );
    expect(uploadMutator.update).toHaveBeenCalledWith(
      'upload-1',
      expect.objectContaining({ status: UploadStatus.READY })
    );
  });

  it('does not downgrade an already-uploaded record when the request journal later conflicts', async () => {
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
    autoActor.synthesize.mockRejectedValue(
      new AutoActorTtsClientError('request journal conflict', 409)
    );

    await expect(
      service.generate('task-tts-1', 'workspace-1', 'user-1', payload)
    ).rejects.toThrow('request journal conflict');

    expect(uploadMutator.update).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });
});
