import { Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';
import { TaskStatus } from '@project/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseSimpleProcessor, type SimpleJobData } from './base-simple.processor';
import type { PocketBaseService } from '../../shared/services/pocketbase.service';

const pocketbase = {
  getTask: vi.fn(),
  updateTask: vi.fn(),
};

class TestSimpleProcessor extends BaseSimpleProcessor<SimpleJobData, unknown> {
  protected readonly logger = new Logger(TestSimpleProcessor.name);
  protected readonly pocketbaseService =
    pocketbase as unknown as PocketBaseService;

  async process(): Promise<unknown> {
    return {};
  }
}

describe('BaseSimpleProcessor failure transitions', () => {
  let processor: TestSimpleProcessor;
  let job: Job<SimpleJobData>;

  beforeEach(() => {
    pocketbase.getTask.mockReset().mockResolvedValue({
      id: 'task-1',
      status: TaskStatus.RUNNING,
    });
    pocketbase.updateTask.mockReset().mockResolvedValue({});
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    processor = new TestSimpleProcessor();
    job = {
      id: 'job-1',
      queueName: 'speech',
      data: { taskId: 'task-1', workspaceId: 'ws-1', input: {} },
      attemptsMade: 1,
      opts: { attempts: 5 },
    } as unknown as Job<SimpleJobData>;
  });

  it('marks an UnrecoverableError FAILED before the retry budget is exhausted', async () => {
    await processor.onFailed(job, new UnrecoverableError('permanent conflict'));

    expect(pocketbase.updateTask).toHaveBeenCalledWith(
      'task-1',
      expect.objectContaining({
        status: TaskStatus.FAILED,
        errorLog: expect.stringContaining('permanent conflict'),
      })
    );
  });

  it('keeps retryable errors RUNNING while attempts remain', async () => {
    await processor.onFailed(job, new Error('temporary network failure'));

    expect(pocketbase.updateTask).toHaveBeenCalledWith('task-1', {
      status: TaskStatus.RUNNING,
    });
  });
});
