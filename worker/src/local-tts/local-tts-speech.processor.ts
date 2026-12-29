import { Logger } from '@nestjs/common';
import { Processor } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { ZodError } from 'zod';
import { GenerateSpeechPayloadSchema, TaskType } from '@project/shared';
import { BaseSimpleProcessor, type SimpleJobData } from '../queue/processors';
import { QUEUE_NAMES } from '../queue/queue.constants';
import { PocketBaseService } from '../shared/services/pocketbase.service';
import { AudioGenerationOrchestratorService } from '../tasks/audio-generation-orchestrator.service';
import { LocalTtsEngineError } from './local-tts.errors';

interface SpeechJobData extends SimpleJobData {
  workspaceId: string;
  userId: string;
}

@Processor(QUEUE_NAMES.SPEECH, { concurrency: 1 })
export class LocalTtsSpeechProcessor extends BaseSimpleProcessor<SpeechJobData, Record<string, unknown>> {
  protected readonly logger = new Logger(LocalTtsSpeechProcessor.name);
  protected readonly pocketbaseService: PocketBaseService;

  constructor(
    pocketbaseService: PocketBaseService,
    private readonly audioGenerationOrchestrator: AudioGenerationOrchestratorService
  ) {
    super();
    this.pocketbaseService = pocketbaseService;
  }

  async process(job: Job<SpeechJobData>): Promise<Record<string, unknown>> {
    const { taskId, workspaceId, userId } = job.data;
    if (!taskId || !workspaceId || !userId) {
      throw new UnrecoverableError('Speech job is missing its task/workspace/user identity');
    }

    const task = await this.pocketbaseService.getTask(taskId);
    if (!task) throw new UnrecoverableError(`Speech task not found in PocketBase: ${taskId}`);
    if (task.type !== TaskType.GENERATE_SPEECH) {
      throw new UnrecoverableError(`Task ${taskId} has unexpected type ${task.type}; expected ${TaskType.GENERATE_SPEECH}`);
    }
    if (task.WorkspaceRef !== workspaceId || task.UserRef !== userId) {
      throw new UnrecoverableError(`Speech job ${taskId} does not match the stored task workspace/user references`);
    }

    try {
      const payload = GenerateSpeechPayloadSchema.parse(job.data.input);
      return await this.audioGenerationOrchestrator.generate(taskId, workspaceId, userId, payload);
    } catch (error) {
      if (error instanceof ZodError || (error instanceof LocalTtsEngineError && !error.retryable)) {
        throw new UnrecoverableError(error instanceof Error ? error.message : String(error));
      }
      // Only a positively identified runtime-lock collision is retryable.
      // Unknown synthesis outcomes are journaled and fail closed; they must
      // never trigger automatic regeneration.
      throw error;
    }
  }
}