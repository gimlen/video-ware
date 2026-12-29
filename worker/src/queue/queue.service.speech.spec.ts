import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskStatus, TaskType } from '@project/shared';
import { QueueService } from './queue.service';
import { FlowService } from './flow.service';
import { JobService } from './job.service';
import { QUEUE_NAMES } from './queue.constants';

describe('QueueService local narration routing', () => {
  const transcodeQueue = { add: vi.fn() };
  const intelligenceQueue = { add: vi.fn() };
  const renderQueue = { add: vi.fn() };
  const speechQueue = { add: vi.fn() };
  const flowService = { addFlow: vi.fn() };
  const jobService = {} as JobService;

  let service: QueueService;

  beforeEach(() => {
    vi.clearAllMocks();
    speechQueue.add.mockResolvedValue({ id: 'speech-job-1' });
    service = new QueueService(
      ...([
        transcodeQueue,
        intelligenceQueue,
        renderQueue,
        speechQueue,
        flowService,
        jobService,
      ] as any)
    );
  });

  it('submits one speech job using the PocketBase task ID as the BullMQ job ID', async () => {
    const task = {
      id: 'task-tts-123',
      type: TaskType.GENERATE_SPEECH,
      status: TaskStatus.QUEUED,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
      payload: {
        text: 'Пример текста для озвучки.',
        voiceProfileId: 'voice-main',
        seed: 42,
        generationParameters: { steps: 200, timesteps: 10, cfg: 2, temperature: 1 },
      },
    } as any;

    await expect(service.enqueueTask(task)).resolves.toBe('speech-job-1');

    expect(speechQueue.add).toHaveBeenCalledTimes(1);
    expect(speechQueue.add).toHaveBeenCalledWith(
      'generate-speech',
      {
        taskId: 'task-tts-123',
        workspaceId: 'workspace-1',
        userId: 'user-1',
        input: task.payload,
      },
      expect.objectContaining({ jobId: 'task-tts-123' })
    );
    expect(transcodeQueue.add).not.toHaveBeenCalled();
    expect(intelligenceQueue.add).not.toHaveBeenCalled();
    expect(renderQueue.add).not.toHaveBeenCalled();
  });

  it('keeps task IDs stable across repeated enqueue attempts', async () => {
    speechQueue.add
      .mockResolvedValueOnce({ id: 'speech-job-1' })
      .mockResolvedValueOnce({ id: 'speech-job-1' });
    const task = {
      id: 'task-tts-retry',
      type: TaskType.GENERATE_SPEECH,
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
      payload: {
        text: 'Retry keeps the original request identity.',
        voiceProfileId: 'voice-main',
        seed: 7,
      },
    } as any;

    await service.enqueueTask(task);
    await service.enqueueTask(task);

    expect(speechQueue.add).toHaveBeenCalledTimes(2);
    expect(speechQueue.add.mock.calls.map((call) => call[2].jobId)).toEqual([
      'task-tts-retry',
      'task-tts-retry',
    ]);
  });
});
