import { Job, UnrecoverableError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskType } from '@project/shared';
import type { PocketBaseService } from '../shared/services/pocketbase.service';
import { AutoActorTtsClientError } from './autoactor-tts.client';
import { AutoActorSpeechProcessor } from './autoactor-speech.processor';
import { AudioGenerationOrchestratorService } from '../tasks/audio-generation-orchestrator.service';

describe('AutoActorSpeechProcessor retry policy', () => {
  const pocketbase = {
    getTask: vi.fn(),
  };
  const orchestrator = {
    generate: vi.fn(),
  };

  let processor: AutoActorSpeechProcessor;
  let job: Job<any>;

  beforeEach(() => {
    pocketbase.getTask.mockReset().mockResolvedValue({
      id: 'task-tts-1',
      type: TaskType.GENERATE_SPEECH,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    });
    orchestrator.generate.mockReset().mockResolvedValue({
      uploadId: 'upload-1',
    });
    processor = new AutoActorSpeechProcessor(
      pocketbase as unknown as PocketBaseService,
      orchestrator as unknown as AudioGenerationOrchestratorService
    );
    job = {
      id: 'task-tts-1',
      data: {
        taskId: 'task-tts-1',
        workspaceId: 'workspace-1',
        userId: 'user-1',
        input: {
          text: 'Тестовая озвучка.',
          voiceProfileId: 'voice-main',
          seed: 42,
        },
      },
    } as Job<any>;
  });

  it('completes a valid speech job through the audio orchestrator', async () => {
    await expect(processor.process(job)).resolves.toEqual({
      uploadId: 'upload-1',
    });
    expect(orchestrator.generate).toHaveBeenCalledWith(
      'task-tts-1',
      'workspace-1',
      'user-1',
      expect.objectContaining({
        text: 'Тестовая озвучка.',
        voiceProfileId: 'voice-main',
        seed: 42,
      })
    );
  });

  it('stops retries for permanent AutoActor conflicts', async () => {
    orchestrator.generate.mockRejectedValue(
      new AutoActorTtsClientError('request journal conflict', 409)
    );

    await expect(processor.process(job)).rejects.toBeInstanceOf(
      UnrecoverableError
    );
  });

  it('allows retry for an explicitly retryable busy response', async () => {
    orchestrator.generate.mockRejectedValue(
      new AutoActorTtsClientError(
        'runtime busy',
        503,
        undefined,
        true
      )
    );

    await expect(processor.process(job)).rejects.toMatchObject({
      statusCode: 503,
      retryable: true,
    });
  });

  it('allows retry after an unknown-outcome transport failure', async () => {
    orchestrator.generate.mockRejectedValue(
      new AutoActorTtsClientError(
        'network outcome unknown',
        undefined,
        undefined,
        true
      )
    );

    await expect(processor.process(job)).rejects.toMatchObject({
      statusCode: undefined,
      retryable: true,
    });
  });

  it('fails invalid task payloads without wasting queue retries', async () => {
    job.data.input = {};

    await expect(processor.process(job)).rejects.toBeInstanceOf(
      UnrecoverableError
    );
    expect(orchestrator.generate).not.toHaveBeenCalled();
  });
});
