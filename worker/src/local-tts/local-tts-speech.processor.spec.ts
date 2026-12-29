import { Job, UnrecoverableError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskType } from '@project/shared';
import type { PocketBaseService } from '../shared/services/pocketbase.service';
import { LocalTtsEngineError } from './local-tts.errors';
import { LocalTtsSpeechProcessor } from './local-tts-speech.processor';
import { AudioGenerationOrchestratorService } from '../tasks/audio-generation-orchestrator.service';

describe('LocalTtsSpeechProcessor retry policy', () => {
  const pocketbase = { getTask: vi.fn() };
  const orchestrator = { generate: vi.fn() };
  let processor: LocalTtsSpeechProcessor;
  let job: Job<any>;

  beforeEach(() => {
    pocketbase.getTask.mockReset().mockResolvedValue({
      id: 'task-tts-1',
      type: TaskType.GENERATE_SPEECH,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    });
    orchestrator.generate.mockReset().mockResolvedValue({ uploadId: 'upload-1' });
    processor = new LocalTtsSpeechProcessor(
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
          voiceProfileId: 'clear-narrator',
          seed: 42,
        },
      },
    } as Job<any>;
  });

  it('completes a valid speech job through the audio orchestrator', async () => {
    await expect(processor.process(job)).resolves.toEqual({ uploadId: 'upload-1' });
    expect(orchestrator.generate).toHaveBeenCalledWith(
      'task-tts-1',
      'workspace-1',
      'user-1',
      expect.objectContaining({ text: 'Тестовая озвучка.', voiceProfileId: 'clear-narrator', seed: 42 })
    );
  });

  it('stops retries for an unknown or conflicting synthesis journal', async () => {
    orchestrator.generate.mockRejectedValue(new LocalTtsEngineError(
      'previous synthesis outcome is unknown',
      undefined,
      false,
      undefined,
      true
    ));
    await expect(processor.process(job)).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('allows retry only for an explicitly retryable runtime lock collision', async () => {
    orchestrator.generate.mockRejectedValue(new LocalTtsEngineError('runtime busy', 503, true));
    await expect(processor.process(job)).rejects.toMatchObject({ statusCode: 503, retryable: true });
  });

  it('fails invalid task payloads without wasting queue retries', async () => {
    job.data.input = {};
    await expect(processor.process(job)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(orchestrator.generate).not.toHaveBeenCalled();
  });

  it('rejects a job when the stored task identity does not match the queue payload', async () => {
    job.data.workspaceId = 'another-workspace';
    await expect(processor.process(job)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(orchestrator.generate).not.toHaveBeenCalled();
  });
});