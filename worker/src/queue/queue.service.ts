import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUE_NAMES } from './queue.constants';
import { FlowService } from './flow.service';
import { JobService } from './job.service';
import { TaskType, isWorkspaceTask } from '@project/shared';
import type { Task, WorkspaceTask } from '@project/shared';

/**
 * QueueService provides a thin wrapper around BullMQ queues.
 * BullMQ handles job deduplication via jobId, so we don't need
 * custom dedup logic. Bull Board provides job tracking and management UI.
 */
@Injectable()
export class QueueService {
  private readonly logger = new Logger(QueueService.name);

  constructor(
    @InjectQueue(QUEUE_NAMES.TRANSCODE) private transcodeQueue: Queue,
    @InjectQueue(QUEUE_NAMES.INTELLIGENCE) private intelligenceQueue: Queue,
    @InjectQueue(QUEUE_NAMES.RENDER) private renderQueue: Queue,
    @InjectQueue(QUEUE_NAMES.SPEECH) private speechQueue: Queue,
    private readonly flowService: FlowService,
    private readonly jobService: JobService
  ) {}

  /**
   * Single entry point for enqueueing tasks.
   * Exhaustive switch ensures all TaskType enum values are handled.
   *
   * @param task - Task to enqueue
   * @returns Job ID or parent job ID
   */
  async enqueueTask(task: Task): Promise<string> {
    this.logger.debug(`Enqueueing task ${task.id} (type: ${task.type})`);

    // System tasks (cleanup, full_ingest) are handled upstream by their
    // orchestrators and never reach this router, so everything here must
    // carry workspace + user context — the flow builders depend on it.
    if (!isWorkspaceTask(task)) {
      throw new Error(
        `Task ${task.id} (type: ${task.type}) is missing WorkspaceRef/UserRef and cannot be enqueued`
      );
    }

    switch (task.type as TaskType) {
      // Flow-based jobs (multi-step with parent-child relationships)
      case TaskType.PROCESS_UPLOAD:
        return this.addTranscodeJob(task);

      case TaskType.DETECT_LABELS:
        return this.addIntelligenceJob(task);

      case TaskType.RENDER_TIMELINE:
        return this.addRenderJob(task);

      case TaskType.GENERATE_SPEECH:
        return this.addSpeechJob(task);

      // FULL_INGEST is handled upstream by IngestOrchestratorService (it creates
      // Media and fans out PROCESS_UPLOAD/DETECT_LABELS), so it never reaches the
      // queue router. Reaching here means an unexpected/unhandled task type.
      default: {
        throw new Error(`Unknown task type: ${task.type}`);
      }
    }
  }

  /**
   * Add a transcode job to the queue.
   * Creates a flow with parent-child jobs for step-based processing.
   */
  async addTranscodeJob(task: WorkspaceTask) {
    return this.jobService.submitTranscodeJob(task);
  }

  /**
   * Add an intelligence job to the queue.
   * Creates a flow with parent-child jobs for step-based processing.
   */
  async addIntelligenceJob(task: WorkspaceTask) {
    return this.jobService.submitLabelsJob(task);
  }

  /**
   * Add a render job to the queue.
   * Creates a flow with parent-child jobs for step-based processing.
   */
  async addRenderJob(task: WorkspaceTask) {
    return this.jobService.submitRenderJob(task);
  }

  /**
   * Add a standalone speech job. BullMQ uses the PocketBase Task ID as its
   * job ID, so concurrent polls and retries cannot enqueue a second synthesis
   * identity for the same task.
   */
  async addSpeechJob(task: WorkspaceTask): Promise<string> {
    const job = await this.speechQueue.add(
      'generate-speech',
      {
        taskId: task.id,
        workspaceId: task.WorkspaceRef,
        userId: task.UserRef,
        input: task.payload,
      },
      { jobId: task.id }
    );
    return String(job.id ?? task.id);
  }

  /**
   * Get metrics for all queues.
   * Use Bull Board for detailed job tracking and management.
   */
  async getQueueMetrics() {
    const [
      transcodeMetrics,
      intelligenceMetrics,
      renderMetrics,
      speechMetrics,
    ] = await Promise.all([
      this.getQueueStats(this.transcodeQueue),
      this.getQueueStats(this.intelligenceQueue),
      this.getQueueStats(this.renderQueue),
      this.getQueueStats(this.speechQueue),
    ]);

    return {
      transcode: transcodeMetrics,
      intelligence: intelligenceMetrics,
      render: renderMetrics,
      speech: speechMetrics,
    };
  }

  private async getQueueStats(queue: Queue) {
    const [waiting, active, completed, failed, delayed] = await Promise.all([
      queue.getWaitingCount(),
      queue.getActiveCount(),
      queue.getCompletedCount(),
      queue.getFailedCount(),
      queue.getDelayedCount(),
    ]);

    return { waiting, active, completed, failed, delayed };
  }
}
